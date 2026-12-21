import assert from "assert";
import base64url from "base64url";
import { createServer } from "http";
import { Server } from "socket.io";
import { cleanup } from "./SIO/support/util";
import { WebPubSubAdapterInternal, WebPubSubAdapterProxy } from "../src/SIO/components/web-pubsub-adapter";
import { WebPubSubServiceCaller } from "../src/serverProxies";

type ServiceCall = {
  api: "sendToAll" | "groupSendToAll" | "invoke" | "addConnectionsToGroups" | "removeConnectionsFromGroups";
  filter: string;
  group?: string;
  groups?: string[];
};

type Connection = { connectionId: string; groups: Set<string> };

const groupOf = (namespace: string, room = ""): string =>
  `0~${base64url(namespace)}~${room.length > 0 ? base64url(room) : ""}`;

const inGroup = (namespace: string, room = ""): string => `'${groupOf(namespace, room)}' in groups`;

/**
 * Minimal evaluator for the OData subset accepted by Web PubSub filters, using OData precedence:
 * `not` binds tighter than `and`, which binds tighter than `or`.
 */
function evaluateFilter(filter: string, connection: Connection): boolean {
  const tokenPattern = /'(?:[^']|'')*'|\(|\)|[A-Za-z]+/g;
  const tokens = filter.match(tokenPattern) ?? [];
  assert.strictEqual(filter.replace(tokenPattern, "").trim(), "", `Unexpected characters in filter: ${filter}`);
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const take = (expected?: string): string => {
    const token = tokens[pos++];
    if (token === undefined || (expected !== undefined && token.toLowerCase() !== expected)) {
      throw new Error(`Expected '${expected}' but got '${token}' in filter: ${filter}`);
    }
    return token;
  };
  const literal = (): string => {
    const token = take();
    if (!token.startsWith("'")) throw new Error(`Expected string literal but got '${token}' in filter: ${filter}`);
    return token.slice(1, -1).replace(/''/g, "'");
  };
  const primary = (): boolean => {
    if (peek() === "(") {
      take("(");
      const value = orExpr();
      take(")");
      return value;
    }
    if (peek()?.toLowerCase() === "connectionid") {
      take();
      take("eq");
      return connection.connectionId === literal();
    }
    const group = literal();
    take("in");
    take("groups");
    return connection.groups.has(group);
  };
  const unary = (): boolean => {
    if (peek()?.toLowerCase() === "not") {
      take();
      return !unary();
    }
    return primary();
  };
  const andExpr = (): boolean => {
    let value = unary();
    while (peek()?.toLowerCase() === "and") {
      take();
      value = unary() && value;
    }
    return value;
  };
  const orExpr = (): boolean => {
    let value = andExpr();
    while (peek()?.toLowerCase() === "or") {
      take();
      value = andExpr() || value;
    }
    return value;
  };
  const result = orExpr();
  if (pos !== tokens.length) throw new Error(`Unparsed trailing tokens in filter: ${filter}`);
  return result;
}

class FakeService implements WebPubSubServiceCaller {
  public calls: ServiceCall[] = [];
  private _waiters: Array<() => void> = [];

  async sendToConnection(): Promise<void> {
    return;
  }
  async sendToAll(_message: string, options?: { filter: string; contentType: string }): Promise<void> {
    this._record({ api: "sendToAll", filter: options?.filter ?? "" });
  }
  async removeConnectionsFromGroups(groups: string[], filter: string): Promise<void> {
    this._record({ api: "removeConnectionsFromGroups", filter, groups });
  }
  async addConnectionsToGroups(groups: string[], filter: string): Promise<void> {
    this._record({ api: "addConnectionsToGroups", filter, groups });
  }
  group(groupName: string) {
    return {
      removeConnection: async (): Promise<void> => {
        return;
      },
      sendToAll: async (_message: string, options?: { filter: string; contentType: string }): Promise<void> => {
        this._record({ api: "groupSendToAll", filter: options?.filter ?? "", group: groupName });
      },
    };
  }
  async invoke(
    _message: string,
    body: (data: Uint8Array | undefined, end: boolean) => void,
    options?: { filter: string; contentType: string }
  ): Promise<void> {
    this._record({ api: "invoke", filter: options?.filter ?? "" });
    body(undefined, true);
  }

  async nextCall(): Promise<ServiceCall> {
    if (this.calls.length === 0) await new Promise<void>((resolve) => this._waiters.push(resolve));
    return this.calls.shift() as ServiceCall;
  }

  private _record(call: ServiceCall): void {
    this.calls.push(call);
    this._waiters.splice(0).forEach((resolve) => resolve());
  }
}

/** Computes which connections the service would deliver to for a captured call. */
function recipients(call: ServiceCall, connections: Record<string, Connection>): string[] {
  return Object.entries(connections)
    .filter(([, connection]) => call.api !== "groupSendToAll" || connection.groups.has(call.group as string))
    .filter(([, connection]) => call.filter.length === 0 || evaluateFilter(call.filter, connection))
    .map(([name]) => name)
    .sort();
}

function connectionsIn(namespace: string, memberships: Record<string, string[]>): Record<string, Connection> {
  return Object.fromEntries(
    Object.entries(memberships).map(([name, rooms]) => [
      name,
      {
        connectionId: name,
        // Every socket also belongs to its namespace group.
        groups: new Set([groupOf(namespace), ...rooms.map((room) => groupOf(namespace, room))]),
      },
    ])
  );
}

describe("Web PubSub adapter OData filters (local)", () => {
  let io: Server;
  let service: FakeService;

  beforeEach(() => {
    service = new FakeService();
    io = new Server(createServer());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    io.adapter(new WebPubSubAdapterProxy(service) as any);
  });

  afterEach(() => cleanup(io));

  const memberships = {
    inR1: ["r1"],
    inR1AndE1: ["r1", "e1"],
    inR2: ["r2"],
    inR2AndE2: ["r2", "e2"],
    inR1R2AndE2: ["r1", "r2", "e2"],
    inE1Only: ["e1"],
    inNoRoom: [],
  };

  it("applies a single exclusion to every room when broadcasting to multiple rooms", async () => {
    io.to(["r1", "r2"]).except("e1").emit("hello");
    const call = await service.nextCall();

    assert.strictEqual(call.api, "sendToAll");
    assert.strictEqual(
      call.filter,
      `(${inGroup("/", "r1")} or ${inGroup("/", "r2")}) and (not (${inGroup("/", "e1")}))`
    );
    assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), [
      "inR1",
      "inR1R2AndE2",
      "inR2",
      "inR2AndE2",
    ]);
  });

  it("applies multiple exclusions to every room when broadcasting to multiple rooms", async () => {
    io.to(["r1", "r2"]).except(["e1", "e2"]).emit("hello");
    const call = await service.nextCall();

    assert.strictEqual(call.api, "sendToAll");
    assert.strictEqual(
      call.filter,
      `(${inGroup("/", "r1")} or ${inGroup("/", "r2")}) and ` +
        `(not (${inGroup("/", "e1")}) and not (${inGroup("/", "e2")}))`
    );
    assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), ["inR1", "inR2"]);
  });

  it("excludes rooms when broadcasting to the whole namespace", async () => {
    io.except(["e1", "e2"]).emit("hello");
    const call = await service.nextCall();

    assert.strictEqual(call.api, "sendToAll");
    assert.strictEqual(
      call.filter,
      `(${inGroup("/")}) and (not (${inGroup("/", "e1")}) and not (${inGroup("/", "e2")}))`
    );
    assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), ["inNoRoom", "inR1", "inR2"]);
  });

  it("excludes rooms when broadcasting to a single room", async () => {
    io.to("r1").except(["e1", "e2"]).emit("hello");
    const call = await service.nextCall();

    assert.strictEqual(call.api, "groupSendToAll");
    assert.strictEqual(call.group, groupOf("/", "r1"));
    assert.strictEqual(call.filter, `not (${inGroup("/", "e1")}) and not (${inGroup("/", "e2")})`);
    assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), ["inR1"]);
  });

  it("keeps the room-only filter unchanged when there are no exclusions", async () => {
    io.to(["r1", "r2"]).emit("hello");
    const call = await service.nextCall();

    assert.strictEqual(call.filter, `${inGroup("/", "r1")} or ${inGroup("/", "r2")}`);
    assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), [
      "inR1",
      "inR1AndE1",
      "inR1R2AndE2",
      "inR2",
      "inR2AndE2",
    ]);
  });

  it("uses namespace-prefixed groups for rooms and exclusions", async () => {
    io.of("/chat").to(["r1", "r2"]).except("e1").emit("hello");
    const call = await service.nextCall();

    assert.strictEqual(
      call.filter,
      `(${inGroup("/chat", "r1")} or ${inGroup("/chat", "r2")}) and (not (${inGroup("/chat", "e1")}))`
    );
    assert.deepStrictEqual(recipients(call, connectionsIn("/chat", memberships)), [
      "inR1",
      "inR1R2AndE2",
      "inR2",
      "inR2AndE2",
    ]);
    // The same room names in another namespace must not match.
    assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), []);
  });

  it("applies exclusions to every room for broadcasts with acknowledgements", async () => {
    io.to(["r1", "r2"])
      .except("e1")
      .timeout(1000)
      .emit("hello", () => undefined);
    const call = await service.nextCall();

    assert.strictEqual(call.api, "invoke");
    assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), [
      "inR1",
      "inR1R2AndE2",
      "inR2",
      "inR2AndE2",
    ]);
  });

  it("applies exclusions to every room when joining and leaving rooms", async () => {
    io.in(["r1", "r2"]).except(["e1", "e2"]).socketsJoin("target");
    const join = await service.nextCall();
    io.in(["r1", "r2"]).except(["e1", "e2"]).socketsLeave("target");
    const leave = await service.nextCall();

    assert.strictEqual(join.api, "addConnectionsToGroups");
    assert.deepStrictEqual(join.groups, [groupOf("/", "target")]);
    assert.strictEqual(leave.api, "removeConnectionsFromGroups");
    for (const call of [join, leave]) {
      assert.deepStrictEqual(recipients(call, connectionsIn("/", memberships)), ["inR1", "inR2"]);
    }
  });

  it("produces well-formed filters for room names containing OData syntax", async () => {
    const trickyRooms = ["it's", "' in groups or '", "a') or ('b", "~/'\"()"];
    io.to(trickyRooms).except(trickyRooms[1]).emit("hello");
    const call = await service.nextCall();

    const connections = connectionsIn("/", {
      inFirst: [trickyRooms[0]],
      inFirstAndExcluded: [trickyRooms[0], trickyRooms[1]],
      inLast: [trickyRooms[3]],
      inNoRoom: [],
    });
    assert.deepStrictEqual(recipients(call, connections), ["inFirst", "inLast"]);
  });

  it("escapes single quotes in connection id filters", async () => {
    const adapter = io.of("/").adapter as unknown as WebPubSubAdapterInternal;
    const connectionId = "conn'); or ('x";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    io.of("/").sockets.set("sid", { conn: { id: connectionId } } as any);

    await adapter.addAll("sid", new Set(["r1"]));
    const call = await service.nextCall();

    assert.strictEqual(call.filter, "connectionId eq 'conn''); or (''x'");
    assert.strictEqual(evaluateFilter(call.filter, { connectionId, groups: new Set() }), true);
    assert.strictEqual(evaluateFilter(call.filter, { connectionId: "x", groups: new Set() }), false);
  });
});
