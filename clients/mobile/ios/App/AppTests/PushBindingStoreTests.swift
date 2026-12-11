#if DEBUG
import CryptoKit
import Foundation
import XCTest
@testable import App

final class PushBindingStoreTests: XCTestCase {
    private let oldOrigin = "https://old-authn.example.test"
    private let currentOrigin = "https://current-authn.example.test"

    func testStaleBackgroundRemoveCallbacksCannotGateReplacementLogin() throws {
        let outcomes: [(status: Int, outcome: String?)] = [
            (403, nil),
            (500, nil),
            (200, "applied"),
            (200, "replay"),
        ]

        for (status, outcome) in outcomes {
            let environment = TestEnvironment(origin: currentOrigin)
            let (store, bootId) = try bootStore(environment)
            let generationA = try providerToken("provider-A", store: store)
            let incarnationA = try openLogin(
                store: store, bootId: bootId, commitSeq: 1, userId: "user-A", familyId: "family-A")
            _ = try registerAndConfirm(
                store: store, environment: environment, incarnation: incarnationA, generation: generationA,
                bearer: "synthetic-bearer-A")
            let installationAccount = try installationAccount(store: store, origin: currentOrigin)

            try closeLogin(store: store, bootId: bootId, commitSeq: 2)
            store.testFlush(edge: false, viaBackground: true)
            drain(store)
            let oldAttempt = try XCTUnwrap(environment.transport.waitForBackgroundCount(1))

            environment.credentials.removeInstallation(account: installationAccount)
            let generationB = try providerToken("provider-B", store: store)
            let incarnationB = try openLogin(
                store: store, bootId: bootId, commitSeq: 3, userId: "user-B", familyId: "family-B")
            _ = try registerAndConfirm(
                store: store, environment: environment, incarnation: incarnationB, generation: generationB,
                bearer: "synthetic-bearer-B")

            let responseBody = try outcome.map {
                try answer(outcome: $0, incarnation: incarnationA)
            }
            store.testDeliverBackground(
                description: oldAttempt.task.taskDescription,
                request: oldAttempt.request,
                responseURL: oldAttempt.request.url,
                status: status,
                body: responseBody)
            drain(store)

            let state = try stateSnapshot(store)
            XCTAssertEqual(activeUser(in: state), "user-B")
            XCTAssertEqual(try installationItemIsConfirmed(
                environment.credentials, account: installationAccount), true)
            XCTAssertEqual(removeCount(in: state), 1)

            try assertCurrentPreferenceSend(
                store: store, environment: environment, incarnation: incarnationB,
                userId: "user-B", origin: currentOrigin)
        }
    }

    func testOldIssuerTransientRetryBypassesCurrentMissingItemRegistrationHold() throws {
        let environment = TestEnvironment(origin: oldOrigin)
        let (oldStore, oldBootId) = try bootStore(environment)
        let generationA = try providerToken("provider-old", store: oldStore)
        let incarnationA = try openLogin(
            store: oldStore, bootId: oldBootId, commitSeq: 1, userId: "user-old", familyId: "family-old")
        _ = try registerAndConfirm(
            store: oldStore, environment: environment, incarnation: incarnationA, generation: generationA,
            bearer: "synthetic-old-bearer")
        try closeLogin(store: oldStore, bootId: oldBootId, commitSeq: 2)

        environment.origin.value = currentOrigin
        let (currentStore, currentBootId) = try bootStore(environment)
        let generationB = try providerToken("provider-current", store: currentStore)
        let incarnationB = try openLogin(
            store: currentStore, bootId: currentBootId, commitSeq: 1,
            userId: "user-current", familyId: "family-current")
        _ = try registerAndConfirm(
            store: currentStore, environment: environment, incarnation: incarnationB, generation: generationB,
            bearer: "synthetic-current-bearer")

        // A current-origin legacy remove with no installation item gets a
        // nonterminal 403. This holds current registration while foreign work
        // remains independently eligible for its old issuer.
        try closeLogin(store: currentStore, bootId: currentBootId, commitSeq: 2)
        let currentAccount = try installationAccount(store: currentStore, origin: currentOrigin)
        environment.credentials.removeInstallation(account: currentAccount)
        let stateBeforeHold = try stateSnapshot(currentStore)
        let currentRemoveKey = try removeKey(in: stateBeforeHold, origin: currentOrigin)
        let oldRemoveKey = try removeKey(in: stateBeforeHold, origin: oldOrigin)

        let backgroundStart = environment.transport.backgroundCount
        currentStore.testFlush(edge: false, viaBackground: true)
        drain(currentStore)
        let currentAttempt = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: backgroundStart, key: currentRemoveKey))
        XCTAssertEqual(taskAttemptMarker(currentAttempt.record.task.taskDescription), "legacy-none")
        XCTAssertTrue(currentAttempt.record.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(currentAttempt.record.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        currentStore.testDeliverBackground(
            description: currentAttempt.record.task.taskDescription,
            request: currentAttempt.record.request,
            responseURL: currentAttempt.record.request.url,
            status: 403,
            body: nil)
        drain(currentStore)
        XCTAssertEqual(removeCount(in: try stateSnapshot(currentStore)), 2)
        XCTAssertNil(try environment.credentials.readInstallation(account: currentAccount))

        let heldFlushStart = environment.transport.backgroundCount
        currentStore.testFlush(edge: false, viaBackground: true)
        drain(currentStore)
        let oldAttempt = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: heldFlushStart, key: oldRemoveKey))
        XCTAssertEqual(environment.transport.backgroundKeys(after: heldFlushStart), [oldRemoveKey])
        XCTAssertEqual(oldAttempt.record.request.url?.absoluteString, "\(oldOrigin)/api/v3/user/push-tokens/remove")
        XCTAssertTrue(oldAttempt.record.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(oldAttempt.record.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        XCTAssertNotNil(oldAttempt.record.body)
        XCTAssertEqual(taskAttemptMarker(oldAttempt.record.task.taskDescription), "legacy-foreign")
        let retryStart = environment.transport.backgroundCount
        currentStore.testDeliverBackground(
            description: oldAttempt.record.task.taskDescription,
            request: oldAttempt.record.request,
            responseURL: oldAttempt.record.request.url,
            status: 503,
            body: nil)
        drain(currentStore)
        XCTAssertEqual(removeCount(in: try stateSnapshot(currentStore)), 2)
        let oldRetry = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: retryStart, key: oldRemoveKey))
        XCTAssertNotEqual(oldRetry.record.task.taskIdentifier, oldAttempt.record.task.taskIdentifier)
        XCTAssertTrue(oldRetry.record.task.resumed)
        XCTAssertEqual(oldRetry.record.request.url?.absoluteString, "\(oldOrigin)/api/v3/user/push-tokens/remove")
        XCTAssertTrue(oldRetry.record.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(oldRetry.record.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        XCTAssertEqual(environment.transport.backgroundKeys(after: retryStart), [oldRemoveKey])

        let generationC = try providerToken("provider-current-again", store: currentStore)
        let incarnationC = try openLogin(
            store: currentStore, bootId: currentBootId, commitSeq: 3,
            userId: "user-current", familyId: "family-current")
        _ = try registerAndConfirm(
            store: currentStore, environment: environment, incarnation: incarnationC,
            generation: generationC, bearer: "synthetic-current-bearer-again")
        try currentStore.testOnQueue { store in
            _ = try store.edit(incarnation: incarnationC, userId: "user-current", set: ["later"])
        }
        let preferenceStart = environment.transport.foregroundCount
        currentStore.testFlush(edge: true, viaBackground: false)
        drain(currentStore)
        let preferenceRequest = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: preferenceStart, path: "/api/v3/user/push-tokens/preferences"))
        environment.transport.completeForeground(
            at: preferenceRequest.index, status: 200,
            body: try answer(
                outcome: "applied", incarnation: incarnationC,
                prefRevision: try preferenceRevision(preferenceRequest.request)))
        drain(currentStore)
    }

    func testOldIssuer403RetainsAndReprobesAfterStoreRecreation() throws {
        let environment = TestEnvironment(origin: oldOrigin)
        let (oldStore, oldBootId) = try bootStore(environment)
        let generationA = try providerToken("provider-old", store: oldStore)
        let incarnationA = try openLogin(
            store: oldStore, bootId: oldBootId, commitSeq: 1, userId: "user-old", familyId: "family-old")
        _ = try registerAndConfirm(
            store: oldStore, environment: environment, incarnation: incarnationA, generation: generationA,
            bearer: "synthetic-old-bearer")
        try closeLogin(store: oldStore, bootId: oldBootId, commitSeq: 2)

        environment.origin.value = currentOrigin
        let (currentStore, currentBootId) = try bootStore(environment)
        let generationB = try providerToken("provider-current", store: currentStore)
        let incarnationB = try openLogin(
            store: currentStore, bootId: currentBootId, commitSeq: 1,
            userId: "user-current", familyId: "family-current")
        _ = try registerAndConfirm(
            store: currentStore, environment: environment, incarnation: incarnationB, generation: generationB,
            bearer: "synthetic-current-bearer")
        let currentAccount = try installationAccount(store: currentStore, origin: currentOrigin)
        let oldRemoveKey = try removeKey(in: stateSnapshot(currentStore), origin: oldOrigin)

        let firstStart = environment.transport.backgroundCount
        currentStore.testFlush(edge: false, viaBackground: true)
        drain(currentStore)
        let firstProbe = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: firstStart, key: oldRemoveKey))
        XCTAssertTrue(firstProbe.record.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(firstProbe.record.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        let wake = expectation(description: "invalid background marker emits a registration wake")
        try currentStore.testOnQueue { store in
            store.registrationRequired = { wake.fulfill() }
        }
        let unknownMarker = try XCTUnwrap(taskDescription(
            firstProbe.record.task.taskDescription, replacingMarker: "legacy-untrusted"))
        let uploadCountBeforeInvalidMarker = environment.transport.backgroundCount
        currentStore.testDeliverBackground(
            description: unknownMarker,
            request: firstProbe.record.request,
            responseURL: firstProbe.record.request.url,
            status: 503,
            body: nil)
        drain(currentStore)
        wait(for: [wake], timeout: 3)
        XCTAssertEqual(removeCount(in: try stateSnapshot(currentStore)), 1)
        XCTAssertTrue(try installationItemIsConfirmed(environment.credentials, account: currentAccount))
        XCTAssertEqual(environment.transport.backgroundCount, uploadCountBeforeInvalidMarker)

        let preRestartStart = environment.transport.backgroundCount
        currentStore.testFlush(edge: false, viaBackground: true)
        drain(currentStore)
        let preRestartProbe = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: preRestartStart, key: oldRemoveKey))
        XCTAssertNotEqual(preRestartProbe.record.task.taskIdentifier, firstProbe.record.task.taskIdentifier)
        currentStore.testDeliverBackground(
            description: preRestartProbe.record.task.taskDescription,
            request: preRestartProbe.record.request,
            responseURL: preRestartProbe.record.request.url,
            status: 403,
            body: nil)
        drain(currentStore)
        XCTAssertEqual(removeCount(in: try stateSnapshot(currentStore)), 1)
        XCTAssertTrue(try installationItemIsConfirmed(environment.credentials, account: currentAccount))

        let heldStart = environment.transport.backgroundCount
        currentStore.testFlush(edge: false, viaBackground: true)
        drain(currentStore)
        XCTAssertEqual(environment.transport.backgroundCount, heldStart)
        XCTAssertEqual(removeCount(in: try stateSnapshot(currentStore)), 1)

        let restartedStore = environment.makeStore()
        let restartedBoot = try boot(restartedStore, origin: currentOrigin)
        let restartedBootId = try XCTUnwrap(restartedBoot["bootId"] as? String)
        _ = try openLogin(
            store: restartedStore, bootId: restartedBootId, commitSeq: 1,
            userId: "user-current", familyId: "family-current")
        let restartStart = environment.transport.backgroundCount
        restartedStore.testFlush(edge: false, viaBackground: true)
        drain(restartedStore)
        let restartProbe = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: restartStart, key: oldRemoveKey))
        XCTAssertNotEqual(restartProbe.record.task.taskIdentifier, preRestartProbe.record.task.taskIdentifier)
        XCTAssertEqual(restartProbe.record.request.url?.absoluteString, "\(oldOrigin)/api/v3/user/push-tokens/remove")
        XCTAssertTrue(restartProbe.record.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(restartProbe.record.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        restartedStore.testDeliverBackground(
            description: restartProbe.record.task.taskDescription,
            request: restartProbe.record.request,
            responseURL: restartProbe.record.request.url,
            status: 403,
            body: nil)
        drain(restartedStore)
        XCTAssertEqual(removeCount(in: try stateSnapshot(restartedStore)), 1)
        XCTAssertTrue(try installationItemIsConfirmed(environment.credentials, account: currentAccount))
    }

    func testLateLegacyNoneForbiddenResponseAfterSettlementDoesNotGateNewLogin() throws {
        let environment = TestEnvironment(origin: currentOrigin)
        let (store, bootId) = try bootStore(environment)
        let generationA = try providerToken("provider-A", store: store)
        let incarnationA = try openLogin(
            store: store, bootId: bootId, commitSeq: 1, userId: "user-A", familyId: "family-A")
        try store.testOnQueue { store in
            _ = try store.stageCleanup(
                userId: "user-A", familyId: "family-A", bearer: "synthetic-bearer-A")
        }
        _ = try registerAndConfirm(
            store: store, environment: environment, incarnation: incarnationA, generation: generationA,
            bearer: "synthetic-bearer-A")
        try closeLogin(store: store, bootId: bootId, commitSeq: 2)

        let authenticatedRemove = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: 0, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertTrue(authenticatedRemove.request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true)
        XCTAssertTrue(authenticatedRemove.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        let currentAccount = try installationAccount(store: store, origin: currentOrigin)
        environment.credentials.removeInstallation(account: currentAccount)
        let backgroundStart = environment.transport.backgroundCount
        store.testFlush(edge: false, viaBackground: true)
        drain(store)
        let oldAttempt = try XCTUnwrap(environment.transport.waitForBackgroundCount(backgroundStart + 1))
        XCTAssertEqual(taskAttemptMarker(oldAttempt.task.taskDescription), "legacy-none")

        environment.transport.completeForeground(
            at: authenticatedRemove.index, status: 200,
            body: try answer(outcome: "applied", incarnation: incarnationA))
        drain(store)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 0)

        _ = try providerToken("provider-B", store: store)
        let incarnationB = try openLogin(
            store: store, bootId: bootId, commitSeq: 3, userId: "user-B", familyId: "family-B")
        store.testDeliverBackground(
            description: oldAttempt.task.taskDescription, request: oldAttempt.request,
            responseURL: oldAttempt.request.url, status: 403, body: nil)
        drain(store)
        let foregroundStart = environment.transport.foregroundCount
        try closeLogin(store: store, bootId: bootId, commitSeq: 4)
        store.testFlush(edge: false, viaBackground: false)
        drain(store)
        let independentCurrentRemove = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: foregroundStart, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertEqual(independentCurrentRemove.request.url?.absoluteString, "\(currentOrigin)/api/v3/user/push-tokens/remove")
        XCTAssertTrue(independentCurrentRemove.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(independentCurrentRemove.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
    }

    func testOriginlessLegacyCallbackAfterOriginChangeDoesNotGateCurrentLogin() throws {
        let cases: [(status: Int, settledBeforeOriginChange: Bool)] = [
            (503, false),
            (0, false),
            (503, true),
        ]
        for (status, settledBeforeOriginChange) in cases {
            let environment = TestEnvironment(origin: oldOrigin)
            let (creationStore, creationBootId) = try bootStore(environment)
            let oldIncarnation = try openLogin(
                store: creationStore, bootId: creationBootId, commitSeq: 1,
                userId: "user-legacy", familyId: "family-legacy")
            try closeLogin(store: creationStore, bootId: creationBootId, commitSeq: 2)

            // Model only the removed optional issuer field from a persisted pre-origin journal;
            // the journal and its signed request were produced by the real store above.
            try environment.state.removeJournalOrigins()
            let (oldStore, _) = try bootStore(environment)
            let backgroundStart = environment.transport.backgroundCount
            oldStore.testFlush(edge: false, viaBackground: true)
            drain(oldStore)
            let oldAttempt = try XCTUnwrap(environment.transport.waitForBackgroundCount(backgroundStart + 1))
            XCTAssertEqual(taskAttemptMarker(oldAttempt.task.taskDescription), "legacy-none")
            XCTAssertTrue(oldAttempt.request.value(forHTTPHeaderField: "Authorization") == nil)
            XCTAssertTrue(oldAttempt.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)

            if settledBeforeOriginChange {
                let duplicateStart = environment.transport.backgroundCount
                oldStore.testFlush(edge: false, viaBackground: true)
                drain(oldStore)
                let terminalAttempt = try XCTUnwrap(environment.transport.waitForBackgroundCount(duplicateStart + 1))
                XCTAssertNotEqual(terminalAttempt.task.taskIdentifier, oldAttempt.task.taskIdentifier)
                // This historical server row predates installation-secret enrollment;
                // it is the only fixture that may accept this headerless applied answer.
                let legacyReader = PreEnrolledLegacyReaderRow(origin: oldOrigin)
                XCTAssertTrue(legacyReader.acceptsBearerlessRemove(terminalAttempt.request))
                oldStore.testDeliverBackground(
                    description: terminalAttempt.task.taskDescription, request: terminalAttempt.request,
                    responseURL: terminalAttempt.request.url, status: 200,
                    body: try answer(outcome: "applied", incarnation: oldIncarnation))
                drain(oldStore)
                XCTAssertEqual(removeCount(in: try stateSnapshot(oldStore)), 0)
            }

            environment.origin.value = currentOrigin
            let (currentStore, currentBootId) = try bootStore(environment)
            let generationB = try providerToken("provider-current", store: currentStore)
            let incarnationB = try openLogin(
                store: currentStore, bootId: currentBootId, commitSeq: 1,
                userId: "user-current", familyId: "family-current")
            _ = try registerAndConfirm(
                store: currentStore, environment: environment, incarnation: incarnationB,
                generation: generationB, bearer: "synthetic-current-bearer")

            let responseURL: URL? = status == 0 ? nil : oldAttempt.request.url
            currentStore.testDeliverBackground(
                description: oldAttempt.task.taskDescription, request: oldAttempt.request,
                responseURL: responseURL, status: status, body: nil)
            drain(currentStore)

            XCTAssertEqual(activeUser(in: try stateSnapshot(currentStore)), "user-current")
            XCTAssertEqual(removeCount(in: try stateSnapshot(currentStore)), settledBeforeOriginChange ? 0 : 1)
            let currentAccount = try installationAccount(store: currentStore, origin: currentOrigin)
            XCTAssertTrue(try installationItemIsConfirmed(environment.credentials, account: currentAccount))
            try assertCurrentPreferenceSend(
                store: currentStore, environment: environment, incarnation: incarnationB,
                userId: "user-current", origin: currentOrigin)
        }
    }

    func testCleanupTokenAloneDoesNotRetainButKeptBearerRequiresScopedCleanup() throws {
        let bearerless = TestEnvironment(origin: currentOrigin)
        let (bearerlessStore, bearerlessBootId) = try bootStore(bearerless)
        let bearerlessGeneration = try providerToken("provider-no-bearer", store: bearerlessStore)
        let bearerlessIncarnation = try openLogin(
            store: bearerlessStore, bootId: bearerlessBootId, commitSeq: 1,
            userId: "user-no-bearer", familyId: "family-no-bearer")
        _ = try registerAndConfirm(
            store: bearerlessStore, environment: bearerless, incarnation: bearerlessIncarnation,
            generation: bearerlessGeneration, bearer: "synthetic-bearer-no-cleanup")
        try closeLogin(store: bearerlessStore, bootId: bearerlessBootId, commitSeq: 2)
        let bearerlessStart = bearerless.transport.backgroundCount
        bearerlessStore.testFlush(edge: false, viaBackground: true)
        drain(bearerlessStore)
        let bearerlessAttempt = try XCTUnwrap(bearerless.transport.waitForBackgroundCount(bearerlessStart + 1))
        XCTAssertTrue(bearerlessAttempt.request.value(forHTTPHeaderField: "Authorization") == nil)
        bearerlessStore.testDeliverBackground(
            description: bearerlessAttempt.task.taskDescription, request: bearerlessAttempt.request,
            responseURL: bearerlessAttempt.request.url, status: 200,
            body: try answer(outcome: "replay", incarnation: bearerlessIncarnation))
        drain(bearerlessStore)
        XCTAssertEqual(removeCount(in: try stateSnapshot(bearerlessStore)), 0)

        let kept = TestEnvironment(origin: currentOrigin)
        let (keptStore, keptBootId) = try bootStore(kept)
        let keptGeneration = try providerToken("provider-kept", store: keptStore)
        let keptIncarnation = try openLogin(
            store: keptStore, bootId: keptBootId, commitSeq: 1,
            userId: "user-kept", familyId: "family-kept")
        _ = try registerAndConfirm(
            store: keptStore, environment: kept, incarnation: keptIncarnation,
            generation: keptGeneration, bearer: "synthetic-kept-bearer")
        try keptStore.testOnQueue { store in
            _ = try store.stageCleanup(
                userId: "user-kept", familyId: "family-kept", bearer: "synthetic-kept-bearer")
        }
        try closeLogin(store: keptStore, bootId: keptBootId, commitSeq: 2)
        let keptStart = kept.transport.backgroundCount
        keptStore.testFlush(edge: false, viaBackground: true)
        drain(keptStore)
        let keptAttempt = try XCTUnwrap(kept.transport.waitForBackgroundCount(keptStart + 1))
        let authenticatedAttempt = try XCTUnwrap(kept.transport.waitForForegroundRequest(
            after: 0, path: "/api/v3/user/push-tokens/remove"))
        keptStore.testDeliverBackground(
            description: keptAttempt.task.taskDescription, request: keptAttempt.request,
            responseURL: keptAttempt.request.url, status: 200,
            body: try answer(outcome: "applied", incarnation: keptIncarnation))
        drain(keptStore)

        XCTAssertEqual(authenticatedAttempt.request.url?.host, URL(string: currentOrigin)?.host)
        XCTAssertTrue(authenticatedAttempt.request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true)
        XCTAssertTrue(authenticatedAttempt.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        XCTAssertTrue(keptAttempt.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertEqual(removeCount(in: try stateSnapshot(keptStore)), 1)

        kept.transport.completeForeground(
            at: authenticatedAttempt.index, status: 200,
            body: try answer(outcome: "applied", incarnation: keptIncarnation))
        drain(keptStore)
        XCTAssertEqual(removeCount(in: try stateSnapshot(keptStore)), 0)
    }

    func testScopedBearer401FallsBackToBearerlessTerminalProof() throws {
        let environment = TestEnvironment(origin: currentOrigin)
        let (store, bootId) = try bootStore(environment)
        let generation = try providerToken("provider-401", store: store)
        let incarnation = try openLogin(
            store: store, bootId: bootId, commitSeq: 1,
            userId: "user-401", familyId: "family-401")
        try store.testOnQueue { store in
            _ = try store.stageCleanup(userId: "user-401", familyId: "family-401", bearer: "synthetic-bearer-401")
        }
        _ = try registerAndConfirm(
            store: store, environment: environment, incarnation: incarnation, generation: generation,
            bearer: "synthetic-bearer-401")
        try closeLogin(store: store, bootId: bootId, commitSeq: 2)
        let authenticatedAttempt = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: 0, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertTrue(authenticatedAttempt.request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true)
        XCTAssertTrue(authenticatedAttempt.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
        let removeKey = try removeKey(in: stateSnapshot(store), origin: currentOrigin)
        let backgroundStart = environment.transport.backgroundCount
        environment.transport.completeForeground(at: authenticatedAttempt.index, status: 401, body: nil)
        drain(store)

        let bearerlessAttempt = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: backgroundStart, key: removeKey))
        XCTAssertNotEqual(bearerlessAttempt.record.task.taskIdentifier, authenticatedAttempt.task.taskIdentifier)
        XCTAssertTrue(bearerlessAttempt.record.task.resumed)
        XCTAssertTrue(bearerlessAttempt.record.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(bearerlessAttempt.record.request.value(forHTTPHeaderField: "x-push-installation-secret") != nil)
        store.testDeliverBackground(
            description: bearerlessAttempt.record.task.taskDescription,
            request: bearerlessAttempt.record.request,
            responseURL: bearerlessAttempt.record.request.url,
            status: 200,
            body: try answer(outcome: "applied", incarnation: incarnation))
        drain(store)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 0)
    }

    func testSupersededRemainsTerminalLikeTheReleasedClient() throws {
        let environment = TestEnvironment(origin: currentOrigin)
        let (store, bootId) = try bootStore(environment)
        let generation = try providerToken("provider-superseded", store: store)
        let incarnation = try openLogin(
            store: store, bootId: bootId, commitSeq: 1,
            userId: "user-superseded", familyId: "family-superseded")
        _ = try registerAndConfirm(
            store: store, environment: environment, incarnation: incarnation,
            generation: generation, bearer: "synthetic-superseded-bearer")
        try closeLogin(store: store, bootId: bootId, commitSeq: 2)
        let backgroundStart = environment.transport.backgroundCount
        store.testFlush(edge: false, viaBackground: true)
        drain(store)
        let attempt = try XCTUnwrap(environment.transport.waitForBackgroundCount(backgroundStart + 1))

        store.testDeliverBackground(
            description: attempt.task.taskDescription, request: attempt.request,
            responseURL: attempt.request.url, status: 200,
            body: try answer(outcome: "superseded", incarnation: incarnation))
        drain(store)

        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 0)
    }

    private func bootStore(_ environment: TestEnvironment) throws -> (PushBindingStore, String) {
        let store = environment.makeStore()
        let bootId = try XCTUnwrap(try boot(store, origin: environment.origin.value)["bootId"] as? String)
        return (store, bootId)
    }

    private func boot(_ store: PushBindingStore, origin: String) throws -> [String: Any] {
        try XCTUnwrap(try store.testOnQueue {
            try $0.boot(origin: origin, platform: "ios", environment: "production")
        })
    }

    private func providerToken(_ token: String, store: PushBindingStore) throws -> Int64 {
        let result = try XCTUnwrap(try store.testOnQueue { try $0.providerToken(token) })
        return try XCTUnwrap(result["generation"] as? Int64)
    }

    private func openLogin(
        store: PushBindingStore, bootId: String, commitSeq: Int64, userId: String, familyId: String
    ) throws -> Int64 {
        let result = try XCTUnwrap(try store.testOnQueue {
            try $0.transition(
                bootId: bootId, commitSeq: commitSeq, present: true, userId: userId, familyId: familyId)
        })
        return try XCTUnwrap(result["incarnation"] as? Int64)
    }

    private func closeLogin(store: PushBindingStore, bootId: String, commitSeq: Int64) throws {
        _ = try store.testOnQueue {
            try $0.transition(bootId: bootId, commitSeq: commitSeq, present: false, userId: nil, familyId: nil)
        }
    }

    private func registerAndConfirm(
        store: PushBindingStore, environment: TestEnvironment, incarnation: Int64, generation: Int64, bearer: String
    ) throws -> URLRequest {
        let start = environment.transport.foregroundCount
        let completion = expectation(description: "native register completion")
        var result: Result<[String: Any], PushBindingStore.BindingError>?
        store.testRegister(incarnation: incarnation, generation: generation, bearer: bearer) {
            result = $0
            completion.fulfill()
        }
        let requestRecord = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: start, path: "/api/v3/user/push-tokens"))
        let secretHash = try registrationSecretHash(requestRecord.request)
        let prefRevision = try registrationPrefRevision(requestRecord.request)
        let bindingRevision = try registrationBindingRevision(requestRecord.request)
        environment.transport.completeForeground(
            at: requestRecord.index, status: 200,
            body: try answer(
                outcome: "applied", incarnation: incarnation,
                secretHash: secretHash, prefRevision: prefRevision, bindingRevision: bindingRevision))
        wait(for: [completion], timeout: 3)
        drain(store)
        guard let completionResult = result else {
            XCTFail("native registration did not complete")
            return requestRecord.request
        }
        guard case .success(let value) = completionResult else {
            XCTFail("native registration failed")
            return requestRecord.request
        }
        XCTAssertEqual(value["confirmed"] as? Bool, true)
        return requestRecord.request
    }

    private func assertCurrentPreferenceSend(
        store: PushBindingStore, environment: TestEnvironment, incarnation: Int64,
        userId: String, origin: String
    ) throws {
        try store.testOnQueue { store in
            _ = try store.edit(incarnation: incarnation, userId: userId, set: ["done"])
        }
        let start = environment.transport.foregroundCount
        store.testFlush(edge: true, viaBackground: false)
        drain(store)
        let sent = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: start, path: "/api/v3/user/push-tokens/preferences"))
        XCTAssertEqual(sent.request.url?.absoluteString, "\(origin)/api/v3/user/push-tokens/preferences")
        XCTAssertTrue(sent.request.value(forHTTPHeaderField: "Authorization") == nil)
        let header = try XCTUnwrap(sent.request.value(forHTTPHeaderField: "x-push-installation-secret"))
        let sentHash = try secretHeaderHash(header)
        let account = try installationAccount(store: store, origin: origin)
        let savedHash = try environment.credentials.installationSecretHash(account: account)
        XCTAssertEqual(sentHash, savedHash)
    }

    private func installationAccount(store: PushBindingStore, origin: String) throws -> String {
        let snapshot = try stateSnapshot(store)
        let installationId = try XCTUnwrap(snapshot["installationId"] as? String)
        return "installation-v2-" + sha256Hex(Data("\(origin)\n\(installationId)".utf8))
    }

    private func stateSnapshot(_ store: PushBindingStore) throws -> [String: Any] {
        let data = try store.testStateSnapshot()
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func activeUser(in state: [String: Any]) -> String? {
        (state["active"] as? [String: Any])?["userId"] as? String
    }

    private func removeCount(in state: [String: Any]) -> Int {
        (state["removes"] as? [[String: Any]])?.count ?? 0
    }

    private func removeKey(in state: [String: Any], origin: String) throws -> String {
        let removes = try XCTUnwrap(state["removes"] as? [[String: Any]])
        let remove = try XCTUnwrap(removes.first { $0["origin"] as? String == origin })
        return "remove:\(try XCTUnwrap(remove["requestId"] as? String))"
    }

    private func installationItemIsConfirmed(
        _ credentials: MemoryPushBindingCredentials, account: String
    ) throws -> Bool {
        try credentials.readInstallation(account: account)?.first == 1
    }

    private func registrationSecretHash(_ request: URLRequest) throws -> String {
        let stampObject = try registrationStamp(request)
        return try XCTUnwrap(stampObject["installationSecretHash"] as? String)
    }

    private func registrationPrefRevision(_ request: URLRequest) throws -> Int64 {
        let stampObject = try registrationStamp(request)
        return try XCTUnwrap(stampObject["prefRevision"] as? Int64)
    }

    private func registrationBindingRevision(_ request: URLRequest) throws -> Int64 {
        let stampObject = try registrationStamp(request)
        return try XCTUnwrap(stampObject["revision"] as? Int64)
    }

    private func registrationStamp(_ request: URLRequest) throws -> [String: Any] {
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let binding = try XCTUnwrap(object["binding"] as? [String: Any])
        let stamp = try XCTUnwrap(binding["stamp"] as? String)
        let stampData = try XCTUnwrap(decodeBase64URL(stamp))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: stampData) as? [String: Any])
    }

    private func preferenceRevision(_ request: URLRequest) throws -> Int64 {
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let binding = try XCTUnwrap(object["binding"] as? [String: Any])
        let stamp = try XCTUnwrap(binding["stamp"] as? String)
        let stampData = try XCTUnwrap(decodeBase64URL(stamp))
        let stampObject = try XCTUnwrap(JSONSerialization.jsonObject(with: stampData) as? [String: Any])
        return try XCTUnwrap(stampObject["prefRevision"] as? Int64)
    }

    private func secretHeaderHash(_ value: String) throws -> String {
        let secret = try XCTUnwrap(decodeBase64URL(value))
        XCTAssertEqual(secret.count, 32)
        return sha256Hex(secret)
    }

    private func answer(
        outcome: String, incarnation: Int64, secretHash: String? = nil,
        prefRevision: Int64 = 0, bindingRevision: Int64 = 1
    ) throws -> Data {
        var object: [String: Any] = [
            "v": 1,
            "outcome": outcome,
            "incarnation": incarnation,
            "prefRevision": prefRevision,
            "bindingRevision": bindingRevision,
        ]
        if let secretHash { object["installationSecretHash"] = secretHash }
        return try JSONSerialization.data(withJSONObject: object)
    }

    private func taskAttemptMarker(_ description: String?) -> String? {
        guard let description else { return nil }
        let parts = description.split(separator: "|", omittingEmptySubsequences: false)
        return parts.count == 4 ? String(parts[2]) : nil
    }

    private func taskDescription(_ description: String?, replacingMarker marker: String) -> String? {
        guard let description else { return nil }
        var parts = description.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 4 else { return nil }
        parts[2] = marker
        return parts.joined(separator: "|")
    }

    private func drain(_ store: PushBindingStore) {
        let completion = expectation(description: "push binding queue drained")
        store.testDrain { completion.fulfill() }
        wait(for: [completion], timeout: 3)
    }
}

private final class TestEnvironment {
    let state = MemoryPushBindingState()
    let credentials = MemoryPushBindingCredentials()
    let transport = ControlledPushBindingTransport()
    let origin: MutablePushBindingOrigin

    init(origin: String) {
        self.origin = MutablePushBindingOrigin(value: origin)
    }

    func makeStore() -> PushBindingStore {
        PushBindingStore(
            testState: state,
            testCredentials: credentials,
            testOrigin: { self.origin.value },
            testTransport: transport)
    }
}

private struct PreEnrolledLegacyReaderRow {
    let origin: String
    let installationSecretHash: String? = nil

    func acceptsBearerlessRemove(_ request: URLRequest) -> Bool {
        request.httpMethod == "POST"
            && request.url?.absoluteString == "\(origin)/api/v3/user/push-tokens/remove"
            && request.value(forHTTPHeaderField: "Authorization") == nil
            && request.value(forHTTPHeaderField: "x-push-installation-secret") == nil
            && installationSecretHash == nil
    }
}

private final class MutablePushBindingOrigin {
    var value: String
    init(value: String) { self.value = value }
}

private final class MemoryPushBindingState: PushBindingStateBacking {
    private let lock = NSLock()
    private var stored: Data?

    func load() throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }

    func saveAtomically(_ data: Data) throws {
        lock.lock()
        defer { lock.unlock() }
        stored = data
    }

    func removeJournalOrigins() throws {
        lock.lock()
        defer { lock.unlock() }
        guard let stored,
              var state = try JSONSerialization.jsonObject(with: stored) as? [String: Any],
              var removes = state["removes"] as? [[String: Any]] else {
            throw NSError(domain: "test-state-fixture", code: 1)
        }
        for index in removes.indices { removes[index].removeValue(forKey: "origin") }
        state["removes"] = removes
        self.stored = try JSONSerialization.data(withJSONObject: state)
    }
}

private final class MemoryPushBindingCredentials: PushBindingCredentials {
    private let lock = NSRecursiveLock()
    private var installations: [String: Data] = [:]
    private var bearers: [String: String] = [:]
    private var signingKeys: [String: P256.Signing.PrivateKey] = [:]
    private let spkiPrefix = Data([
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01,
        0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    ])

    func readInstallation(account: String) throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return installations[account]
    }

    func addInstallation(account: String, value: Data) throws {
        lock.lock()
        defer { lock.unlock() }
        installations[account] = value
    }

    func updateInstallation(account: String, value: Data) throws {
        lock.lock()
        defer { lock.unlock() }
        guard installations[account] != nil else {
            throw NSError(domain: "test-installation-item", code: 1)
        }
        installations[account] = value
    }

    func sign(installationId: String, bytes: Data) throws -> Data {
        lock.lock()
        defer { lock.unlock() }
        let key = signingKeys[installationId] ?? P256.Signing.PrivateKey()
        signingKeys[installationId] = key
        return try key.signature(for: bytes).derRepresentation
    }

    func publicKey(installationId: String) throws -> String {
        lock.lock()
        defer { lock.unlock() }
        let key = signingKeys[installationId] ?? P256.Signing.PrivateKey()
        signingKeys[installationId] = key
        return (spkiPrefix + key.publicKey.x963Representation).base64EncodedString()
    }

    func putBearer(_ value: String, account: String) throws {
        lock.lock()
        defer { lock.unlock() }
        bearers[account] = value
    }

    func readBearer(account: String) -> String? {
        lock.lock()
        defer { lock.unlock() }
        return bearers[account]
    }

    func deleteBearer(account: String) {
        lock.lock()
        defer { lock.unlock() }
        bearers[account] = nil
    }

    func removeInstallation(account: String) {
        lock.lock()
        defer { lock.unlock() }
        installations[account] = nil
    }

    func installationSecretHash(account: String) throws -> String {
        let item = try XCTUnwrap(try readInstallation(account: account))
        return sha256Hex(Data(item.dropFirst()))
    }

}

private final class ControlledPushBindingTransport: PushBindingTransport {
    typealias Completion = (Data?, URLResponse?, Error?) -> Void

    struct ForegroundRecord {
        let request: URLRequest
        let task: MemoryPushBindingTask
        let completion: Completion
    }

    struct BackgroundRecord {
        let request: URLRequest
        let task: MemoryPushBindingBackgroundTask
        let body: Data?
    }

    private let condition = NSCondition()
    private var nextTaskIdentifier = 1
    private var foregroundRecords: [ForegroundRecord] = []
    private var backgroundRecords: [BackgroundRecord] = []

    var foregroundCount: Int {
        condition.lock()
        defer { condition.unlock() }
        return foregroundRecords.count
    }

    var backgroundCount: Int {
        condition.lock()
        defer { condition.unlock() }
        return backgroundRecords.count
    }

    func foreground(_ request: URLRequest, completion: @escaping Completion) -> any PushBindingTask {
        condition.lock()
        defer {
            condition.broadcast()
            condition.unlock()
        }
        let task = MemoryPushBindingTask(taskIdentifier: nextTaskIdentifier)
        nextTaskIdentifier += 1
        foregroundRecords.append(ForegroundRecord(request: request, task: task, completion: completion))
        return task
    }

    func background(_ request: URLRequest, file: URL) -> any PushBindingBackgroundTask {
        let copiedBody = try? Data(contentsOf: file)
        condition.lock()
        defer {
            condition.broadcast()
            condition.unlock()
        }
        let task = MemoryPushBindingBackgroundTask(taskIdentifier: nextTaskIdentifier)
        nextTaskIdentifier += 1
        backgroundRecords.append(BackgroundRecord(request: request, task: task, body: copiedBody))
        return task
    }

    func waitForForegroundRequest(after count: Int, path: String, timeout: TimeInterval = 3)
        -> (index: Int, request: URLRequest, task: MemoryPushBindingTask)?
    {
        condition.lock()
        defer { condition.unlock() }
        let deadline = Date().addingTimeInterval(timeout)
        while true {
            if foregroundRecords.count > count,
               let index = foregroundRecords.indices.first(where: {
                   $0 >= count && foregroundRecords[$0].request.url?.path == path
               }) {
                return (index, foregroundRecords[index].request, foregroundRecords[index].task)
            }
            if !condition.wait(until: deadline) { return nil }
        }
    }

    func waitForBackgroundCount(_ count: Int, timeout: TimeInterval = 3) -> BackgroundRecord? {
        condition.lock()
        defer { condition.unlock() }
        let deadline = Date().addingTimeInterval(timeout)
        while backgroundRecords.count < count {
            if !condition.wait(until: deadline) { return nil }
        }
        return backgroundRecords[count - 1]
    }

    func waitForBackgroundRequest(after count: Int, key: String, timeout: TimeInterval = 3)
        -> (index: Int, record: BackgroundRecord)?
    {
        condition.lock()
        defer { condition.unlock() }
        let deadline = Date().addingTimeInterval(timeout)
        while true {
            if let index = backgroundRecords.indices.first(where: {
                $0 >= count && Self.requestKey(backgroundRecords[$0].task.taskDescription) == key
            }) {
                return (index, backgroundRecords[index])
            }
            if !condition.wait(until: deadline) { return nil }
        }
    }

    func backgroundKeys(after count: Int) -> [String] {
        condition.lock()
        defer { condition.unlock() }
        return backgroundRecords.indices.compactMap { index in
            guard index >= count else { return nil }
            return Self.requestKey(backgroundRecords[index].task.taskDescription)
        }
    }

    private static func requestKey(_ description: String?) -> String? {
        guard let description else { return nil }
        let parts = description.split(separator: "|", omittingEmptySubsequences: false)
        return parts.count == 4 ? String(parts[1]) : nil
    }

    func completeForeground(at index: Int, status: Int, body: Data?) {
        condition.lock()
        let record = foregroundRecords[index]
        condition.unlock()
        guard let url = record.request.url,
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)
        else {
            record.completion(body, nil, NSError(domain: "test-http-response", code: 1))
            return
        }
        record.completion(body, response, nil)
    }
}

private class MemoryPushBindingTask: PushBindingTask {
    let taskIdentifier: Int
    private(set) var resumed = false
    private(set) var cancelled = false

    init(taskIdentifier: Int) { self.taskIdentifier = taskIdentifier }
    func resume() { resumed = true }
    func cancel() { cancelled = true }
}

private final class MemoryPushBindingBackgroundTask: MemoryPushBindingTask, PushBindingBackgroundTask {
    var taskDescription: String?
    var earliestBeginDate: Date?
}

private func base64URL(_ data: Data) -> String {
    data.base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}

private func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

private func decodeBase64URL(_ value: String) -> Data? {
    let encoded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    let padded = encoded + String(repeating: "=", count: (4 - encoded.count % 4) % 4)
    return Data(base64Encoded: padded)
}
#endif
