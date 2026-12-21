
# Changelog

## [Unreleased]

### Fixed

- Resume queued direct Socket.IO messages after an asynchronous send with both Engine.IO 6.5 and 6.6, preserving sends started by callbacks.
- Declare Engine.IO `^6.5.5` as a direct runtime dependency instead of relying on a transitive dependency.
- Await listener setup and cleanup in the Engine.IO protocol-violation tests.
- Route raw Engine.IO test requests to the active test hub and await all broadcast acknowledgements before cleanup.
- Apply `except()` rooms to every target room when broadcasting to, or joining or leaving, multiple rooms, and quote values in service filters correctly.

## [2.0.0] - 2026-08-21

### Breaking Changes

- Require Node.js 22 or later.

### Fixed

- Prevent idle tunnel connections from reconnecting when using `@azure/web-pubsub-client` 1.0.4 or later [#1020](https://github.com/Azure/azure-webpubsub/issues/1020)

## [1.2.1] - 2026-04-22

- Upgrade internal package `awps-tunnel` [#https://github.com/Azure/azure-webpubsub/pull/880](https://github.com/Azure/azure-webpubsub/pull/880) empty string subprotocol rejected issue

## [1.2.0] - 2024-7-10

### Dependencies
- [`socket.io@~4.7.2`](https://github.com/socketio/socket.io/tree/4.7.2) ([diff](https://github.com/socketio/socket.io/compare/4.6.1...4.7.2)) [#762](https://github.com/Azure/azure-webpubsub/pull/762)

### Fixed
- Avoid using private method from Engine.IO [#763](https://github.com/Azure/azure-webpubsub/pull/763)

## [1.1.0] - 2024-3-19

- Messages sending to the same room or broadcast can guarantee order [#665](https://github.com/Azure/azure-webpubsub/pull/665)

## [1.0.1] - 2023-11-17

- Fix a bug in passport authentication mechanism [#653](https://github.com/Azure/azure-webpubsub/pull/653)

## [1.0.0] - 2023-11-16

- GA version
- Downgrade the dependency `@azure/web-pubsub` to stable version

## [1.0.0-beta.6] - 2023-09-19

### Features

- **BREAKING CHANGE** Remove `configureNegotiateOptions` in `AzureSocketIOCommonOptions` and add `negotiate` middleware instead [#596](https://github.com/Azure/azure-webpubsub/pull/596)
- Add `usePassport` and `restorePassport` for passport integration [#596](https://github.com/Azure/azure-webpubsub/pull/596)

### Bug Fixes

- Fix async issue in `UseAzureSocketIO` [#603](https://github.com/Azure/azure-webpubsub/pull/603)

## [1.0.0-beta.5] - 2023-08-21

- Init preview version for @azure/web-pubsub-socket.io