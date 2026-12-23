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
        let wakeCount = RequiredCounter(currentStore, drain: drain)
        XCTAssertEqual(wakeCount.count, 1)
        wakeCount.install(on: currentStore, drain: drain)
        XCTAssertEqual(wakeCount.count, 1)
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

    func testValidLengthWrongHashEchoDoesNotConfirmRegistration() throws {
        let fixture = try openRegisterFixture(suffix: "wrong-hash")
        let held = try holdRegister(fixture)
        let echoed = String(repeating: "a", count: 64)
        XCTAssertNotEqual(echoed, try registrationSecretHash(held.request))

        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: echoed,
            prefRevision: try registrationPrefRevision(held.request),
            bindingRevision: try registrationBindingRevision(held.request)))

        try assertRefused(held, fixture, itemBytes: held.originalItem)
        try assertControlRegisterConfirms(fixture)
    }

    func testSupersededAnswerWithCorrectHashDoesNotConfirmRegistration() throws {
        let fixture = try openRegisterFixture(suffix: "superseded-hash")
        let held = try holdRegister(fixture)

        try settle(held, fixture, body: answer(
            outcome: "superseded", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: try registrationPrefRevision(held.request),
            bindingRevision: try registrationBindingRevision(held.request)))

        try assertRefused(held, fixture, itemBytes: held.originalItem)
        try assertControlRegisterConfirms(fixture)
    }

    func testHeldRegisterReplyAfterSecureItemReplacementDoesNotConfirmReplacement() throws {
        let fixture = try openRegisterFixture(suffix: "replaced-item")
        let held = try holdRegister(fixture)
        let replacement = Data([0]) + Data(repeating: 7, count: 32)
        try fixture.environment.credentials.updateInstallation(account: fixture.account, value: replacement)

        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: try registrationPrefRevision(held.request),
            bindingRevision: try registrationBindingRevision(held.request)))

        try assertRefused(held, fixture, itemBytes: replacement)
        try assertControlRegisterConfirms(fixture)
    }

    // MARK: Bearerless remove on an unconfirmed candidate

    func testRemoveOnUnconfirmedCandidateSettlesWhenAuthnHoldsTheLostRegister() throws {
        for channel in RemoveChannel.allCases {
            let (fixture, candidate) = try closeWithUnansweredCandidate("held-\(channel)")
            let sent = try sendRemove(fixture, channel: channel)
            try assertSentOnCandidate(sent, candidate, fixture)

            sent.answer(200, try answer(
                outcome: "applied", incarnation: fixture.incarnation, secretHash: candidate))

            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 0)
            try assertItemUnconfirmed(fixture, hash: candidate)
        }
    }

    func testRemoveOnUnconfirmedCandidateSettlesOnAHashlessTombstone() throws {
        for channel in RemoveChannel.allCases {
            let (fixture, candidate) = try closeWithUnansweredCandidate("tombstone-\(channel)")
            let sent = try sendRemove(fixture, channel: channel)
            try assertSentOnCandidate(sent, candidate, fixture)

            sent.answer(200, try answer(outcome: "applied", incarnation: fixture.incarnation))

            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 0)
            try assertItemUnconfirmed(fixture, hash: candidate)
        }
    }

    func testRemoveOnUnconfirmedCandidateKeepsItsJournalWhenNothingIsEnrolled() throws {
        for channel in RemoveChannel.allCases {
            let (fixture, candidate) = try closeWithUnansweredCandidate("not-enrolled-\(channel)")
            let sent = try sendRemove(fixture, channel: channel)
            try assertSentOnCandidate(sent, candidate, fixture)
            let before = fixture.environment.transport.backgroundCount

            // The close followed a stamped register, so the row is replayed.
            sent.answer(200, try answer(outcome: "not-enrolled", incarnation: fixture.incarnation))

            try assertRetriedOnTheCandidate(fixture, channel: channel, since: before, candidate: candidate)
        }
    }

    func testForbiddenRemoveOnTheSameUnconfirmedCandidateKeepsItsJournalAndRetries() throws {
        for channel in RemoveChannel.allCases {
            let (fixture, candidate) = try openFixtureWithUnansweredCandidate("forbidden-\(channel)")
            let readsBeforeClose = fixture.environment.credentials.installationReadCounts[fixture.account, default: 0]
            try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            drain(fixture.store)
            let readsAfterClose = fixture.environment.credentials.installationReadCounts[fixture.account, default: 0]
            XCTAssertEqual(readsAfterClose - readsBeforeClose, 1)
            let sent = try sendRemove(fixture, channel: channel)
            let readsAfterExplicitCopy = fixture.environment.credentials.installationReadCounts[fixture.account, default: 0]
            XCTAssertEqual(readsAfterExplicitCopy - readsAfterClose, channel == .background ? 1 : 0)
            try assertSentOnCandidate(sent, candidate, fixture)
            let before = fixture.environment.transport.backgroundCount

            // An older installation with a different hash holds the row.
            sent.answer(403, nil)

            try assertRetriedOnTheCandidate(fixture, channel: channel, since: before, candidate: candidate)
        }
    }

    func testRecheckedCandidateRefusalReachesHandoffBeforeAFailedCharge() throws {
        let (fixture, candidate) = try closeWithUnansweredCandidate("recheck-candidate-save")
        let store = fixture.store
        let transport = fixture.environment.transport
        let sent = try sendRemove(fixture, channel: .foreground)
        try assertSentOnCandidate(sent, candidate, fixture)
        let required = RequiredCounter(store, drain: drain)
        let demands = required.count
        let background = transport.backgroundCount
        fixture.environment.credentials.failingReadsByAccount[fixture.account] = 1
        sent.answer(403, nil)
        XCTAssertTrue(transport.waitForRefusalReadCount(1))
        fixture.environment.state.failNextSave()
        XCTAssertTrue(transport.runRefusalRead(at: 0))
        drainWake(store)
        drain(store)

        // Preparing the candidate copy requests registration. Only the
        // actual charge needs a save, and a failed charge cannot dispatch.
        XCTAssertEqual(required.count, demands + 1)
        XCTAssertEqual(transport.backgroundCount, background)
        XCTAssertEqual(removeAttempts(in: try stateSnapshot(store)), 0)
        store.testFlush(edge: false, viaBackground: true)
        drain(store)
        try assertRetriedOnTheCandidate(fixture, channel: .foreground, since: background, candidate: candidate)
    }

    func testForbiddenRemoveOnTheUnconfirmedCandidateSurvivesRelaunchAndSpendsItsBudget() throws {
        let (fixture, candidate) = try closeWithUnansweredCandidate("budget")
        let key = try removeKey(in: stateSnapshot(fixture.store), origin: fixture.environment.origin.value)
        var sent = try sendRemove(fixture, channel: .background)
        for attempt in 1...8 {
            try assertSentOnCandidate(sent, candidate, fixture)
            XCTAssertEqual(removeAttempts(in: try stateSnapshot(fixture.store)), attempt)
            let before = fixture.environment.transport.backgroundCount
            sent.answer(403, nil)
            if attempt < 8 {
                sent = try backgroundRemove(fixture, key: key, after: before)
            } else {
                XCTAssertEqual(fixture.environment.transport.backgroundCount, before)
            }
        }
        fixture.store.testFlush(edge: false, viaBackground: true)
        drain(fixture.store)
        XCTAssertEqual(fixture.environment.transport.backgroundCount, 8)

        // The spent budget and the journal row are on disk for a relaunch.
        let restarted = fixture.environment.makeStore()
        let persisted = try stateSnapshot(restarted)
        XCTAssertEqual(removeCount(in: persisted), 1)
        XCTAssertEqual(removeAttempts(in: persisted), 8)
        let relaunched = RegisterFixture(
            environment: fixture.environment, store: restarted, incarnation: fixture.incarnation,
            generation: fixture.generation, account: fixture.account, bootId: fixture.bootId)
        _ = try boot(restarted, origin: fixture.environment.origin.value)
        XCTAssertEqual(removeAttempts(in: try stateSnapshot(restarted)), 0)

        let resent = try sendRemove(relaunched, channel: .background)
        try assertSentOnCandidate(resent, candidate, relaunched)
        XCTAssertEqual(removeAttempts(in: try stateSnapshot(restarted)), 1)
    }

    func testForbiddenRemoveWhoseCandidateChangedInFlightIsHeldUntilANewConfirmedItem() throws {
        let (fixture, candidate) = try closeWithUnansweredCandidate("changed")
        let sent = try sendRemove(fixture, channel: .background)
        try assertSentOnCandidate(sent, candidate, fixture)
        let required = RequiredCounter(fixture.store, drain: drain)
        let beforeRefusal = required.count
        let replacementSecret = Data(repeating: 9, count: 32)
        let replacement = Data([0]) + replacementSecret
        try fixture.environment.credentials.updateInstallation(account: fixture.account, value: replacement)
        let before = fixture.environment.transport.backgroundCount

        sent.answer(403, nil)

        XCTAssertGreaterThan(required.count, beforeRefusal)
        XCTAssertEqual(fixture.environment.transport.backgroundCount, before)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
        XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: fixture.account), replacement)

        // The close-time foreground copy is still unanswered and in flight.
        let stale = try XCTUnwrap(fixture.environment.transport.waitForUnansweredForegroundRequest(
            path: "/api/v3/user/push-tokens/remove"))
        fixture.environment.transport.failForeground(at: stale.index)
        drain(fixture.store)
        try fixture.environment.credentials.updateInstallation(
            account: fixture.account, value: Data([1]) + replacementSecret)
        let resent = try sendRemove(fixture, channel: .foreground)
        try assertSentOnCandidate(resent, sha256Hex(replacementSecret), fixture)
        resent.answer(200, try answer(outcome: "applied", incarnation: fixture.incarnation))
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 0)
    }

    /// A refused remove is never dropped: a confirmed item's bearerless 403
    /// unconfirms the item, clears pending registers, wakes registration and
    /// keeps the journal row.
    func testForbiddenRemoveOnAConfirmedItemStillHoldsRegistrationAndUnconfirmsIt() throws {
        let fixture = try openRegisterFixture(suffix: "confirmed-403")
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        let confirmed = try fixture.environment.credentials.installationSecretHash(account: fixture.account)
        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)
        let sent = try sendRemove(fixture, channel: .foreground)
        try assertSentOnCandidate(sent, confirmed, fixture)
        let required = RequiredCounter(fixture.store, drain: drain)

        sent.answer(403, nil)

        XCTAssertGreaterThanOrEqual(required.count, 1)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
        try assertItemUnconfirmed(fixture, hash: confirmed)
    }

    func testHeldConfirmedItemRemoveStaysJournaledAndResumesOnlyWithAUsableCredential() throws {
        let fixture = try openRegisterFixture(suffix: "confirmed-403-held")
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        let confirmed = try fixture.environment.credentials.installationSecretHash(account: fixture.account)
        let secret = Data(try XCTUnwrap(
            try fixture.environment.credentials.readInstallation(account: fixture.account)).dropFirst())
        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)
        try sendRemove(fixture, channel: .foreground).answer(403, nil)
        let transport = fixture.environment.transport
        let foreground = transport.foregroundCount
        let background = transport.backgroundCount

        // Held: neither session sends, and no copy was queued by the refusal.
        fixture.store.testFlush(edge: true, viaBackground: false)
        fixture.store.testFlush(edge: true, viaBackground: true)
        drain(fixture.store)
        XCTAssertEqual(transport.foregroundCount, foreground)
        XCTAssertEqual(transport.backgroundCount, background)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.environment.makeStore())), 1)

        // A confirmed item again is the usable credential; a relaunch resumes.
        try fixture.environment.credentials.updateInstallation(
            account: fixture.account, value: Data([1]) + secret)
        let restarted = fixture.environment.makeStore()
        _ = try boot(restarted, origin: fixture.environment.origin.value)
        let relaunched = RegisterFixture(
            environment: fixture.environment, store: restarted, incarnation: fixture.incarnation,
            generation: fixture.generation, account: fixture.account, bootId: fixture.bootId)
        let resumed = try sendRemove(relaunched, channel: .foreground)
        try assertSentOnCandidate(resumed, confirmed, relaunched)
        resumed.answer(200, try answer(outcome: "applied", incarnation: fixture.incarnation))
        XCTAssertEqual(removeCount(in: try stateSnapshot(restarted)), 0)
    }

    func testTerminalRemoveStatusesSettleTheCandidateRowButUnauthorizedIsRetained() throws {
        for channel in RemoveChannel.allCases {
            for status in [400, 409, 413, 415] {
                let (fixture, candidate) = try closeWithUnansweredCandidate("terminal-\(status)-\(channel)")
                let sent = try sendRemove(fixture, channel: channel)
                try assertSentOnCandidate(sent, candidate, fixture)
                let before = fixture.environment.transport.backgroundCount

                sent.answer(status, nil)

                XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 0, "\(status) \(channel)")
                XCTAssertEqual(fixture.environment.transport.backgroundCount, before, "\(status) \(channel)")
            }
            let (fixture, candidate) = try closeWithUnansweredCandidate("unauthorized-\(channel)")
            let sent = try sendRemove(fixture, channel: channel)
            let before = fixture.environment.transport.backgroundCount

            sent.answer(401, nil)

            try assertRetriedOnTheCandidate(fixture, channel: channel, since: before, candidate: candidate)
        }
    }

    func testLateForbiddenFromAnUnconfirmedAttemptAfterConfirmationIsStaleAndRekicksTheRemove() throws {
        for channel in RemoveChannel.allCases {
            let (fixture, candidate) = try closeWithUnansweredCandidate("late-403-\(channel)")
            let key = try removeKey(in: stateSnapshot(fixture.store), origin: fixture.environment.origin.value)
            let sent = try sendRemove(fixture, channel: channel)
            try assertSentOnCandidate(sent, candidate, fixture)
            let attemptsAtSend = try XCTUnwrap(removeAttempts(in: try stateSnapshot(fixture.store)))
            let item = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
            // The same secret is confirmed while the attempt is on the wire.
            let confirmed = Data([1]) + Data(item.dropFirst())
            try fixture.environment.credentials.updateInstallation(account: fixture.account, value: confirmed)
            let required = RequiredCounter(fixture.store, drain: drain)
            // The unconfirmed send already requested registration before listener installation.
            let beforeRefusal = required.count
            XCTAssertEqual(beforeRefusal, 1)
            let transport = fixture.environment.transport
            let foreground = transport.foregroundCount
            let background = transport.backgroundCount

            sent.answer(403, nil)

            XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: fixture.account), confirmed)
            XCTAssertEqual(required.count, beforeRefusal)
            let state = try stateSnapshot(fixture.store)
            XCTAssertEqual(removeCount(in: state), 1)
            XCTAssertGreaterThanOrEqual(try XCTUnwrap(removeAttempts(in: state)), attemptsAtSend)
            let rekick = try awaitRemoveRequest(fixture, key: key, foreground: foreground, background: background)
            XCTAssertNil(rekick.value(forHTTPHeaderField: "Authorization"))
            let header = try XCTUnwrap(rekick.value(forHTTPHeaderField: "x-push-installation-secret"))
            XCTAssertEqual(try secretHeaderHash(header), candidate)
        }
    }

    func testCurrentConfirmation403RecoversButOlderConfirmation403DoesNotInEitherOrder() throws {
        for staleFirst in [true, false] {
            let fixture = try openRegisterFixture(suffix: "confirmation-order-\(staleFirst)")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
                generation: fixture.generation, bearer: "synthetic-bearer")
            try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            drain(fixture.store)
            let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)

            let oldStart = fixture.environment.transport.backgroundCount
            fixture.store.testFlush(edge: false, viaBackground: true)
            drain(fixture.store)
            let oldAttempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(
                after: oldStart, key: key))
            let oldDescription = try XCTUnwrap(oldAttempt.record.task.taskDescription)
            let oldParts = try XCTUnwrap(ParsedPushTaskDescription(oldDescription))
            let oldConfirmationId = try XCTUnwrap(confirmationId(in: stateSnapshot(fixture.store)))
            XCTAssertTrue(oldParts.confirmationId == oldConfirmationId)

            let incarnation = try openLogin(
                store: fixture.store, bootId: fixture.bootId, commitSeq: 3,
                userId: "user-\(fixture.incarnation)", familyId: "family-\(fixture.incarnation)")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: incarnation,
                generation: fixture.generation, bearer: "synthetic-recovered-bearer")
            let currentAttempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(
                after: oldStart + 1, key: key))
            let currentParts = try XCTUnwrap(ParsedPushTaskDescription(currentAttempt.record.task.taskDescription))
            let currentConfirmationId = try XCTUnwrap(confirmationId(in: stateSnapshot(fixture.store)))
            XCTAssertTrue(oldParts.version == "v3" && oldParts.confirmationId != nil)
            XCTAssertTrue(currentParts.version == "v3" && currentParts.confirmationId != nil)
            XCTAssertTrue(currentParts.confirmationId == currentConfirmationId)
            XCTAssertTrue(oldParts.confirmationId != currentParts.confirmationId)

            let scheduledAfterConfirmation = fixture.environment.transport.backgroundCount
            let required = RequiredCounter(fixture.store, drain: drain)
            let requiredBaseline = required.count
            if staleFirst {
                fixture.store.testDeliverBackground(
                    description: oldDescription, request: oldAttempt.record.request,
                    responseURL: oldAttempt.record.request.url, status: 403, body: nil)
                drain(fixture.store)
                XCTAssertEqual(required.count, requiredBaseline)
                XCTAssertTrue(try installationItemIsConfirmed(
                    fixture.environment.credentials, account: fixture.account))
                XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
                XCTAssertEqual(fixture.environment.transport.backgroundCount, scheduledAfterConfirmation)
            }

            fixture.store.testDeliverBackground(
                description: currentAttempt.record.task.taskDescription, request: currentAttempt.record.request,
                responseURL: currentAttempt.record.request.url, status: 403, body: nil)
            drain(fixture.store)
            let afterCurrentRefusal = required.count
            XCTAssertGreaterThan(afterCurrentRefusal, requiredBaseline)
            XCTAssertFalse(try installationItemIsConfirmed(
                fixture.environment.credentials, account: fixture.account))
            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)

            if !staleFirst {
                fixture.store.testDeliverBackground(
                    description: oldDescription, request: oldAttempt.record.request,
                    responseURL: oldAttempt.record.request.url, status: 403, body: nil)
                drain(fixture.store)
                XCTAssertEqual(required.count, afterCurrentRefusal)
                XCTAssertEqual(fixture.environment.transport.backgroundCount, scheduledAfterConfirmation)
                XCTAssertFalse(try installationItemIsConfirmed(
                    fixture.environment.credentials, account: fixture.account))
                XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
            }
        }
    }

    func testOlderForegroundAndBackgroundConfirmationRefusalsDoNotAddFollowUps() throws {
        for channel in RemoveChannel.allCases {
            let fixture = try openRegisterFixture(suffix: "old-confirmation-\(channel)")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
                generation: fixture.generation, bearer: "synthetic-bearer")
            try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            drain(fixture.store)
            let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
            let oldAttempt = try sendRemove(fixture, channel: channel)
            let oldBackgroundCount = fixture.environment.transport.backgroundCount

            let incarnation = try openLogin(
                store: fixture.store, bootId: fixture.bootId, commitSeq: 3,
                userId: "user-old-confirmation", familyId: "family-old-confirmation")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: incarnation,
                generation: fixture.generation, bearer: "synthetic-recovered-bearer")
            let currentAttempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(
                after: oldBackgroundCount, key: key))
            let currentParts = try XCTUnwrap(ParsedPushTaskDescription(currentAttempt.record.task.taskDescription))
            let stateConfirmation = try XCTUnwrap(confirmationId(in: stateSnapshot(fixture.store)))
            XCTAssertTrue(currentParts.confirmationId == stateConfirmation)

            let scheduledBeforeStaleResponse = fixture.environment.transport.backgroundCount
            let required = RequiredCounter(fixture.store, drain: drain)
            let baseline = required.count
            oldAttempt.answer(403, nil)

            XCTAssertEqual(required.count, baseline)
            XCTAssertTrue(try installationItemIsConfirmed(
                fixture.environment.credentials, account: fixture.account))
            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
            XCTAssertEqual(fixture.environment.transport.backgroundCount, scheduledBeforeStaleResponse)
            fixture.store.testDeliverBackground(
                description: currentAttempt.record.task.taskDescription, request: currentAttempt.record.request,
                responseURL: currentAttempt.record.request.url, status: 200,
                body: try answer(outcome: "applied", incarnation: fixture.incarnation))
            drain(fixture.store)
            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 0)
            XCTAssertEqual(fixture.environment.transport.backgroundCount, scheduledBeforeStaleResponse)
        }
    }

    func testOlderConfirmation403AfterRelaunchDoesNotDuplicateTheConfirmedFollowUp() throws {
        let fixture = try openRegisterFixture(suffix: "confirmation-relaunch")
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)
        let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
        let oldStart = fixture.environment.transport.backgroundCount
        fixture.store.testFlush(edge: false, viaBackground: true)
        drain(fixture.store)
        let oldAttempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(
            after: oldStart, key: key))
        let oldParts = try XCTUnwrap(ParsedPushTaskDescription(oldAttempt.record.task.taskDescription))
        let oldConfirmationId = try XCTUnwrap(confirmationId(in: stateSnapshot(fixture.store)))
        XCTAssertTrue(oldParts.confirmationId == oldConfirmationId)

        let incarnation = try openLogin(
            store: fixture.store, bootId: fixture.bootId, commitSeq: 3,
            userId: "user-relaunched", familyId: "family-relaunched")
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: incarnation,
            generation: fixture.generation, bearer: "synthetic-recovered-bearer")
        let currentAttempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(
            after: oldStart + 1, key: key))
        let currentParts = try XCTUnwrap(ParsedPushTaskDescription(currentAttempt.record.task.taskDescription))
        let currentConfirmationId = try XCTUnwrap(confirmationId(in: stateSnapshot(fixture.store)))
        XCTAssertTrue(oldParts.version == "v3" && oldParts.confirmationId != nil)
        XCTAssertTrue(currentParts.version == "v3" && currentParts.confirmationId != nil)
        XCTAssertTrue(currentParts.confirmationId == currentConfirmationId)
        XCTAssertTrue(oldParts.confirmationId != currentParts.confirmationId)

        let restarted = fixture.environment.makeStore()
        _ = try boot(restarted, origin: currentOrigin)
        drain(restarted)
        let scheduledBeforeStaleResponse = fixture.environment.transport.backgroundCount
        let required = RequiredCounter(restarted, drain: drain)
        let requiredBaseline = required.count
        restarted.testDeliverBackground(
            description: currentAttempt.record.task.taskDescription, request: currentAttempt.record.request,
            responseURL: currentAttempt.record.request.url, status: 403, body: nil)
        drain(restarted)
        let afterCurrentRefusal = required.count
        XCTAssertGreaterThan(afterCurrentRefusal, requiredBaseline)
        XCTAssertFalse(try installationItemIsConfirmed(
            fixture.environment.credentials, account: fixture.account))

        restarted.testDeliverBackground(
            description: oldAttempt.record.task.taskDescription, request: oldAttempt.record.request,
            responseURL: oldAttempt.record.request.url, status: 403, body: nil)
        drain(restarted)

        XCTAssertEqual(required.count, afterCurrentRefusal)
        XCTAssertFalse(try installationItemIsConfirmed(
            fixture.environment.credentials, account: fixture.account))
        XCTAssertEqual(removeCount(in: try stateSnapshot(restarted)), 1)
        XCTAssertEqual(fixture.environment.transport.backgroundCount, scheduledBeforeStaleResponse)
    }

    func testOlderConfirmationSuccessStillSettlesAfterReconfirmation() throws {
        let fixture = try openRegisterFixture(suffix: "confirmation-success")
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)
        let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
        let oldStart = fixture.environment.transport.backgroundCount
        fixture.store.testFlush(edge: false, viaBackground: true)
        drain(fixture.store)
        let oldAttempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(
            after: oldStart, key: key))

        let incarnation = try openLogin(
            store: fixture.store, bootId: fixture.bootId, commitSeq: 3,
            userId: "user-success", familyId: "family-success")
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: incarnation,
            generation: fixture.generation, bearer: "synthetic-recovered-bearer")
        let scheduledAfterConfirmation = fixture.environment.transport.backgroundCount

        fixture.store.testDeliverBackground(
            description: oldAttempt.record.task.taskDescription, request: oldAttempt.record.request,
            responseURL: oldAttempt.record.request.url,
            status: 200,
            body: try answer(outcome: "applied", incarnation: fixture.incarnation))
        drain(fixture.store)

        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 0)
        XCTAssertEqual(fixture.environment.transport.backgroundCount, scheduledAfterConfirmation)
    }

    func testLegacyV2CandidateRefusalBeforeOrAcrossConfirmationKeepsTheRow() throws {
        for confirmBeforeRefusal in [false, true] {
            let (fixture, candidate) = try closeWithUnansweredCandidate("legacy-v2-\(confirmBeforeRefusal)")
            let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
            let oldStart = fixture.environment.transport.backgroundCount
            fixture.store.testFlush(edge: false, viaBackground: true)
            drain(fixture.store)
            let oldAttempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(
                after: oldStart, key: key))
            let oldDescription = try XCTUnwrap(oldAttempt.record.task.taskDescription)
            let oldParts = try XCTUnwrap(ParsedPushTaskDescription(oldDescription))
            XCTAssertTrue(oldParts.version == "v2" && oldParts.confirmationId == nil)
            let stateBeforeConfirmation = try stateSnapshot(fixture.store)
            XCTAssertTrue(confirmationId(in: stateBeforeConfirmation) == nil)

            if confirmBeforeRefusal {
                let incarnation = try openLogin(
                    store: fixture.store, bootId: fixture.bootId, commitSeq: 3,
                    userId: "user-legacy-v2", familyId: "family-legacy-v2")
                _ = try registerAndConfirm(
                    store: fixture.store, environment: fixture.environment, incarnation: incarnation,
                    generation: fixture.generation, bearer: "synthetic-bearer")
            }
            let restarted = fixture.environment.makeStore()
            _ = try boot(restarted, origin: currentOrigin)
            let scheduledBeforeOldResponse = fixture.environment.transport.backgroundCount
            let required = RequiredCounter(restarted, drain: drain)
            restarted.testDeliverBackground(
                description: oldDescription, request: oldAttempt.record.request,
                responseURL: oldAttempt.record.request.url, status: 403, body: nil)
            drain(restarted)

            XCTAssertEqual(removeCount(in: try stateSnapshot(restarted)), 1)
            if confirmBeforeRefusal {
                XCTAssertEqual(required.count, 0)
                XCTAssertTrue(try installationItemIsConfirmed(
                    fixture.environment.credentials, account: fixture.account))
                XCTAssertEqual(fixture.environment.transport.backgroundCount, scheduledBeforeOldResponse)
            } else {
                try assertItemUnconfirmed(fixture, hash: candidate)
                XCTAssertEqual(fixture.environment.transport.backgroundKeys(after: scheduledBeforeOldResponse), [key])
            }
        }
    }

    func testRelaunchedStoreRecoversOnValidV2RefusalAndTreatsMalformedV3AsUnidentified() throws {
        let (fixture, hash) = try closeWithUnansweredCandidate("legacy-confirmed")
        // An upgraded installation can have a confirmed item but no confirmation ID in State.
        let item = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
        try fixture.environment.credentials.updateInstallation(
            account: fixture.account, value: Data([1]) + Data(item.dropFirst()))
        let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
        let start = fixture.environment.transport.backgroundCount
        fixture.store.testFlush(edge: false, viaBackground: true)
        drain(fixture.store)
        let upload = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(after: start, key: key))
        let description = try XCTUnwrap(upload.record.task.taskDescription)
        XCTAssertTrue(description.hasPrefix("v2|"))
        let restarted = fixture.environment.makeStore()
        _ = try boot(restarted, origin: currentOrigin)
        XCTAssertTrue(confirmationId(in: try stateSnapshot(restarted)) == nil)
        let required = RequiredCounter(restarted, drain: drain)
        let request = upload.record.request
        let invalid = "v3|" + String(description.dropFirst(3)) + "|not-a-uuid"
        restarted.testDeliverBackground(
            description: invalid, request: request, responseURL: request.url, status: 403, body: nil)
        drain(restarted)
        XCTAssertEqual(required.count, 1)
        XCTAssertTrue(try installationItemIsConfirmed(fixture.environment.credentials, account: fixture.account))
        restarted.testDeliverBackground(
            description: description, request: request, responseURL: request.url, status: 403, body: nil)
        drain(restarted)
        XCTAssertEqual(required.count, 2)
        try assertItemUnconfirmed(fixture, hash: hash)
        XCTAssertEqual(removeCount(in: try stateSnapshot(restarted)), 1)
    }

    func testTransientRemoveSettlementReadRetriesHandoffForForegroundAndBackgroundCopies() throws {
        for channel in RemoveChannel.allCases {
            let fixture = try openRegisterFixture(suffix: "settlement-read-\(channel)")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
                generation: fixture.generation, bearer: "synthetic-bearer")
            try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            drain(fixture.store)
            let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
            let sent = try sendRemove(fixture, channel: channel)
            let backgroundStart = fixture.environment.transport.backgroundCount
            fixture.environment.credentials.failingReads = 2

            sent.answer(503, nil)

            // The transport signals creation before the store sets the marker and resumes the task.
            let retry = try XCTUnwrap(fixture.environment.transport.waitForBackgroundCount(backgroundStart + 1))
            drain(fixture.store)
            XCTAssertTrue(retry.task.resumed)
            XCTAssertEqual(fixture.environment.transport.backgroundKeys(after: backgroundStart), [key])
            XCTAssertEqual(
                try XCTUnwrap(removeAttempts(in: stateSnapshot(fixture.store))),
                channel == .background ? 2 : 1)
            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
            XCTAssertTrue(try installationItemIsConfirmed(
                fixture.environment.credentials, account: fixture.account))
        }
    }

    func testTransientRemoveSettlementWithAReadableChangedItemStaysParked() throws {
        for channel in RemoveChannel.allCases {
            let (fixture, candidate) = try closeWithUnansweredCandidate("changed-settlement-\(channel)")
            let sent = try sendRemove(fixture, channel: channel)
            let backgroundStart = fixture.environment.transport.backgroundCount
            let replacement = Data([0]) + Data(repeating: channel == .foreground ? 42 : 43, count: 32)
            try fixture.environment.credentials.updateInstallation(account: fixture.account, value: replacement)

            sent.answer(503, nil)

            let state = try stateSnapshot(fixture.store)
            XCTAssertEqual(removeCount(in: state), 1)
            XCTAssertEqual(try XCTUnwrap(removeAttempts(in: state)), channel == .background ? 1 : 0)
            XCTAssertEqual(fixture.environment.transport.backgroundCount, backgroundStart)
            let readableHash = sha256Hex(Data(try XCTUnwrap(
                try fixture.environment.credentials.readInstallation(account: fixture.account)).dropFirst()))
            XCTAssertTrue(readableHash == sha256Hex(Data(replacement.dropFirst())))
            XCTAssertTrue(sha256Hex(Data(replacement.dropFirst())) != candidate)
        }
    }

    func testFailedSettlementReadWithAChangedItemParksBothChannelsUntilTheSameItemReturns() throws {
        for failingReads in [1, 2] {
            for channel in RemoveChannel.allCases {
                let (fixture, candidate) = try closeWithUnansweredCandidate(
                    "failed-changed-settlement-\(failingReads)-\(channel)")
                let original = try XCTUnwrap(
                    try fixture.environment.credentials.readInstallation(account: fixture.account))
                let sent = try sendRemove(fixture, channel: channel)
                let backgroundStart = fixture.environment.transport.backgroundCount
                let foregroundStart = fixture.environment.transport.foregroundCount
                let required = RequiredCounter(fixture.store, drain: drain)
                let demandBefore = required.count
                let observed = expectation(description: "handoff reads the replacement item")
                fixture.environment.credentials.nextSuccessfulRead = (fixture.account, observed)
                let replacement = Data([0]) + Data(repeating: channel == .foreground ? 52 : 53, count: 32)
                try fixture.environment.credentials.updateInstallation(account: fixture.account, value: replacement)
                fixture.environment.credentials.failingReadsByAccount[fixture.account] = failingReads

                sent.answer(503, nil)
                wait(for: [observed], timeout: 5)
                drainWake(fixture.store)
                drain(fixture.store)
                XCTAssertGreaterThan(required.count, demandBefore)
                let held = try stateSnapshot(fixture.store)
                XCTAssertEqual(removeCount(in: held), 1)
                XCTAssertEqual(
                    try XCTUnwrap(removeAttempts(in: held)), channel == .background ? 1 : 0)
                XCTAssertEqual(fixture.environment.transport.backgroundCount, backgroundStart)
                XCTAssertEqual(fixture.environment.transport.foregroundCount, foregroundStart)
                let readableReplacement = try XCTUnwrap(
                    try fixture.environment.credentials.readInstallation(account: fixture.account))
                XCTAssertTrue(sha256Hex(Data(readableReplacement.dropFirst())) ==
                              sha256Hex(Data(replacement.dropFirst())))
                XCTAssertTrue(sha256Hex(Data(readableReplacement.dropFirst())) != candidate)

                try fixture.environment.credentials.updateInstallation(account: fixture.account, value: original)
                let retry = try sendRemove(fixture, channel: channel)
                XCTAssertTrue(retry.request.url?.absoluteString ==
                              "\(currentOrigin)/api/v3/user/push-tokens/remove")
                XCTAssertNil(retry.request.value(forHTTPHeaderField: "Authorization"))
                let header = try XCTUnwrap(retry.request.value(forHTTPHeaderField: "x-push-installation-secret"))
                XCTAssertTrue(try secretHeaderHash(header) == candidate)
                XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
            }
        }
    }

    func testTransientCurrentBearerlessForbiddenSettlementRechecksTheSameItemForBothChannels() throws {
        for channel in RemoveChannel.allCases {
            let fixture = try openRegisterFixture(suffix: "transient-current-403-\(channel)")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
                generation: fixture.generation, bearer: "synthetic-bearer")
            try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            let confirmedHash = try fixture.environment.credentials.installationSecretHash(account: fixture.account)
            let sent = try sendRemove(fixture, channel: channel)
            let foreground = fixture.environment.transport.foregroundCount
            let background = fixture.environment.transport.backgroundCount
            let required = RequiredCounter(fixture.store, drain: drain)
            let read = expectation(description: "delayed recheck reads this installation account")
            fixture.environment.credentials.nextSuccessfulRead = (fixture.account, read)
            fixture.environment.credentials.failingReadsByAccount[fixture.account] = 1

            sent.answer(403, nil)
            XCTAssertTrue(fixture.environment.transport.waitForRefusalReadCount(1))
            XCTAssertTrue(fixture.environment.transport.runRefusalRead(at: 0))
            wait(for: [read], timeout: 3)
            drainWake(fixture.store)
            drain(fixture.store)

            XCTAssertEqual(fixture.environment.transport.scheduledRefusalReadDelays, [1])
            XCTAssertEqual(required.count, 1)
            XCTAssertEqual(fixture.environment.transport.foregroundCount, foreground)
            XCTAssertEqual(fixture.environment.transport.backgroundCount, background)
            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
            XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(fixture.store))),
                           channel == .background ? 1 : 0)
            let unconfirmed = try XCTUnwrap(
                try fixture.environment.credentials.readInstallation(account: fixture.account))
            XCTAssertEqual(unconfirmed.first, 0)
            XCTAssertTrue(sha256Hex(Data(unconfirmed.dropFirst())) == confirmedHash)
        }
    }

    func testPersistentTransientForbiddenSettlementReadRequestsRegistrationAfterThreeTimedRechecks() throws {
        for channel in RemoveChannel.allCases {
            let fixture = try openRegisterFixture(suffix: "persistent-current-403-\(channel)")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
                generation: fixture.generation, bearer: "synthetic-bearer")
            try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            let confirmedHash = try fixture.environment.credentials.installationSecretHash(account: fixture.account)
            let sent = try sendRemove(fixture, channel: channel)
            let foreground = fixture.environment.transport.foregroundCount
            let background = fixture.environment.transport.backgroundCount
            let required = RequiredCounter(fixture.store, drain: drain)
            fixture.environment.credentials.failingReadAccounts.insert(fixture.account)
            sent.answer(403, nil)

            for index in 0..<3 {
                XCTAssertTrue(fixture.environment.transport.waitForRefusalReadCount(1))
                XCTAssertEqual(fixture.environment.transport.scheduledRefusalReadDelays,
                               Array([1.0, 2.0, 4.0].prefix(index + 1)))
                XCTAssertTrue(fixture.environment.transport.runRefusalRead(at: 0))
                drain(fixture.store)
                XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
                XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(fixture.store))),
                               channel == .background ? 1 : 0)
                if index < 2 { XCTAssertEqual(required.count, 0) }
            }
            XCTAssertEqual(fixture.environment.transport.scheduledRefusalReadDelays, [1, 2, 4])

            drainWake(fixture.store)
            drain(fixture.store)
            XCTAssertEqual(required.count, 1)
            XCTAssertEqual(fixture.environment.transport.foregroundCount, foreground)
            XCTAssertEqual(fixture.environment.transport.backgroundCount, background)
            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
            fixture.environment.credentials.failingReadAccounts.remove(fixture.account)
            let unchanged = try XCTUnwrap(
                try fixture.environment.credentials.readInstallation(account: fixture.account))
            XCTAssertEqual(unchanged.first, 1)
            XCTAssertTrue(sha256Hex(Data(unchanged.dropFirst())) == confirmedHash)
        }
    }

    func testSpentEightAttemptForbiddenJournalDoesNotCreateASecondScopedCleanup() throws {
        let (environment, store, account, key, authenticated) = try keptBearerRemoveFixture("persistent-403-auth")
        try completeInitialCleanupAsClosed(authenticated, environment: environment, store: store)
        let foregroundBefore = environment.transport.foregroundCount
        let backgroundBefore = environment.transport.backgroundCount
        for _ in 0..<8 {
            store.testFlush(edge: false, viaBackground: true)
        }
        drain(store)
        XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(store))), 8)
        let signed = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: backgroundBefore + 7, key: key))
        let required = RequiredCounter(store, drain: drain)
        environment.credentials.failingReadAccounts.insert(account)
        deliverForbidden(signed.record, store: store)
        runThreeRefusalReads(environment: environment, store: store)
        drainWake(store)
        XCTAssertEqual(required.count, 1)
        XCTAssertEqual(environment.transport.foregroundCount, foregroundBefore)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundBefore + 8)
        XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(store))), 8)
    }

    func testCurrentBackgroundRefusalKeepsScopedCleanupEligibleWhenReadsOrHandoffSaveFail() throws {
        enum Failure { case persistentRead, firstReadThenCharge }
        for failure in [Failure.persistentRead, .firstReadThenCharge] {
            let (environment, store, account, key, initial) = try keptBearerRemoveFixture("eligible-403-\(failure)")
            let authorization = try XCTUnwrap(initial.request.value(forHTTPHeaderField: "Authorization"))
            let initialStamp = try XCTUnwrap(binding(of: initial.request)["stamp"] as? String)
            try completeInitialCleanupAsClosed(initial, environment: environment, store: store)

            let backgroundBefore = environment.transport.backgroundCount
            store.testFlush(edge: false, viaBackground: true)
            drain(store)
            let signed = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
                after: backgroundBefore, key: key))
            XCTAssertTrue(signed.record.request.value(forHTTPHeaderField: "Authorization") == nil)
            XCTAssertNotNil(signed.record.request.value(forHTTPHeaderField: "x-push-installation-secret"))
            let foregroundBefore = environment.transport.foregroundCount
            let required = RequiredCounter(store, drain: drain)
            let expectedDemand: Int
            switch failure {
            case .persistentRead:
                environment.credentials.failingReadAccounts.insert(account)
                deliverForbidden(signed.record, store: store)
                runThreeRefusalReads(environment: environment, store: store)
                expectedDemand = 1
            case .firstReadThenCharge:
                environment.credentials.failingReadsByAccount[account] = 1
                deliverForbidden(signed.record, store: store)
                XCTAssertTrue(environment.transport.waitForRefusalReadCount(1))
                XCTAssertEqual(environment.transport.scheduledRefusalReadDelays, [1])

                let itemRead = expectation(description: "delayed refusal reads the unchanged installation item")
                environment.credentials.nextSuccessfulRead = (account: account, observed: itemRead)
                environment.state.failNextSave()
                XCTAssertTrue(environment.transport.runRefusalRead(at: 0))
                wait(for: [itemRead], timeout: 3)
                drain(store)
                expectedDemand = 0
            }

            XCTAssertEqual(required.count, expectedDemand)
            XCTAssertEqual(environment.transport.backgroundCount, backgroundBefore + 1)
            let cleanup = try XCTUnwrap(environment.transport.waitForForegroundRequest(
                after: foregroundBefore, path: "/api/v3/user/push-tokens/remove"))
            XCTAssertTrue(cleanup.request.value(forHTTPHeaderField: "Authorization") == authorization)
            XCTAssertTrue(cleanup.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)
            XCTAssertTrue((try binding(of: cleanup.request)["stamp"] as? String) == initialStamp)
            XCTAssertEqual(environment.transport.foregroundCount, foregroundBefore + 1)
            XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)
            XCTAssertEqual(removeAttempts(in: try stateSnapshot(store)), 1)

            // A notification registered on the store queue must still be pending
            // when the next main-queue turn observes the held cleanup.
            let wake = expectation(description: "wake completes after cleanup")
            let checkpoint = expectation(description: "wake observer installed")
            store.testWakeDrained {
                do {
                    let state = try self.stateSnapshot(store)
                    XCTAssertEqual(self.removeCount(in: state), 0)
                } catch {
                    XCTFail("could not read the journal at wake completion")
                }
                wake.fulfill()
            }
            store.testDrain { DispatchQueue.main.async { checkpoint.fulfill() } }
            wait(for: [checkpoint], timeout: 3)
            environment.transport.completeForeground(
                at: cleanup.index, status: 200,
                body: try answer(outcome: "applied", incarnation: 1))
            wait(for: [wake], timeout: 3)
            XCTAssertEqual(required.count, expectedDemand)
            XCTAssertEqual(environment.transport.backgroundCount, backgroundBefore + 1)
        }
    }

    func testSameStoreBootResetsRetryStepForAuthenticatedRequestAlreadyInFlight() throws {
        let (environment, store, account, _, initial) = try keptBearerRemoveFixture(
            "boot-authenticated-request-in-flight")
        let authorization = try XCTUnwrap(initial.request.value(forHTTPHeaderField: "Authorization"))
        try completeInitialCleanupAsClosed(initial, environment: environment, store: store)
        let start = environment.transport.foregroundCount
        store.testFlush(edge: false, viaBackground: false)
        drain(store)
        let second = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: start, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertTrue(second.request.value(forHTTPHeaderField: "Authorization") == authorization)

        _ = try boot(store, origin: currentOrigin)
        let backgroundBefore = environment.transport.backgroundCount
        environment.credentials.failingReadAccounts.insert(account)
        environment.transport.completeForeground(at: second.index, status: 503, body: nil)
        drain(store)
        XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, [30])
        XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(store))), 0)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)

        XCTAssertTrue(environment.transport.runForegroundRetry(at: 0))
        drain(store)
        let retry = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: second.index + 1, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertTrue(retry.request.value(forHTTPHeaderField: "Authorization") == authorization)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundBefore)
    }

    func testSameStoreBootResetsRetryStepForAnAuthenticatedSendAfterBearerlessInFlight() throws {
        let (environment, store, account, _, initial) = try keptBearerRemoveFixture(
            "boot-bearerless-request-in-flight")
        try completeInitialCleanupAsClosed(initial, environment: environment, store: store)
        let bearerAccount = try keptBearerAccount(store)
        let authorization = try XCTUnwrap(initial.request.value(forHTTPHeaderField: "Authorization"))
        let bearer = try XCTUnwrap(environment.credentials.readBearer(account: bearerAccount))
        environment.credentials.deleteBearer(account: bearerAccount)

        let bearerlessStart = environment.transport.foregroundCount
        store.testFlush(edge: false, viaBackground: false)
        drain(store)
        let bearerless = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: bearerlessStart, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertTrue(bearerless.request.value(forHTTPHeaderField: "Authorization") == nil)
        XCTAssertTrue(bearerless.request.value(forHTTPHeaderField: "x-push-installation-secret") != nil)
        let backgroundBeforeBoot = environment.transport.backgroundCount

        _ = try boot(store, origin: currentOrigin)
        drain(store)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundBeforeBoot)
        try environment.credentials.putBearer(bearer, account: bearerAccount)
        environment.transport.completeForeground(
            at: bearerless.index, status: 200,
            body: try answer(outcome: "closed", incarnation: 1))
        drain(store)

        let authenticatedStart = environment.transport.foregroundCount
        store.testFlush(edge: false, viaBackground: false)
        drain(store)
        let authenticated = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: authenticatedStart, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertTrue(authenticated.request.value(forHTTPHeaderField: "Authorization") == authorization)
        XCTAssertTrue(authenticated.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)

        let backgroundBeforePreparation = environment.transport.backgroundCount
        environment.credentials.failingReadAccounts.insert(account)
        environment.transport.completeForeground(at: authenticated.index, status: 503, body: nil)
        drain(store)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundBeforePreparation)
        XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, [30])
        XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(store))), 0)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)
    }

    func testPersistentForbiddenReadCannotDuplicateAnAlreadyRunningScopedCleanup() throws {
        let (environment, store, account, key, initial) = try keptBearerRemoveFixture("persistent-403-in-flight")
        let foregroundBefore = environment.transport.foregroundCount
        let backgroundBefore = environment.transport.backgroundCount
        store.testFlush(edge: false, viaBackground: true)
        drain(store)
        let signed = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: backgroundBefore, key: key))
        let required = RequiredCounter(store, drain: drain)
        environment.credentials.failingReadAccounts.insert(account)
        deliverForbidden(signed.record, store: store)
        runThreeRefusalReads(environment: environment, store: store)

        XCTAssertEqual(required.count, 1)
        XCTAssertEqual(environment.transport.foregroundCount, foregroundBefore)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundBefore + 1)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)

        drainWake(store)
        try completeInitialCleanupAsClosed(initial, environment: environment, store: store)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)
        XCTAssertEqual(environment.transport.foregroundCount, foregroundBefore)
    }

    func testPersistentBackgroundForbiddenReadWithoutAReadableBearerDoesNotCreateAuthenticatedCleanup() throws {
        let (environment, store, account, key, initial) = try keptBearerRemoveFixture("persistent-403-no-bearer")
        try completeInitialCleanupAsClosed(initial, environment: environment, store: store)
        let bearerAccount = try keptBearerAccount(store)
        environment.credentials.deleteBearer(account: bearerAccount)
        let foregroundBefore = environment.transport.foregroundCount
        let backgroundBefore = environment.transport.backgroundCount
        store.testFlush(edge: false, viaBackground: true)
        drain(store)
        let signed = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
            after: backgroundBefore, key: key))
        let required = RequiredCounter(store, drain: drain)
        environment.credentials.failingReadAccounts.insert(account)
        deliverForbidden(signed.record, store: store)
        runThreeRefusalReads(environment: environment, store: store)
        drainWake(store)

        XCTAssertEqual(required.count, 1)
        XCTAssertEqual(environment.transport.foregroundCount, foregroundBefore)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundBefore + 1)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)
        XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(store))), 1)
    }

    func testHeldRegisterAnswerOnlyReopensTheCurrentLoginOnLegacyClose() throws {
        enum Change { case current, rotated, closed, pending }
        let cases: [(Change, Bool)] = [
            (.rotated, false), (.closed, false), (.pending, false),
            (.current, true), (.rotated, true), (.pending, true),
        ]
        for (scenario, legacyClose) in cases {
            let fixture = try openRegisterFixture(suffix: "late-register-\(scenario)")
            let held = try holdRegister(fixture)
            let beforeConfirmation = confirmationId(in: try stateSnapshot(fixture.store))

            switch scenario {
            case .current:
                break
            case .rotated:
                _ = try providerToken("provider-rotated-\(scenario)", store: fixture.store)
            case .closed:
                try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            case .pending:
                fixture.environment.state.failNextSave()
                XCTAssertThrowsError(try closeLogin(
                    store: fixture.store, bootId: fixture.bootId, commitSeq: 2))
            }
            drain(fixture.store)

            let foregroundBeforeAnswer = fixture.environment.transport.foregroundCount
            let backgroundBeforeAnswer = fixture.environment.transport.backgroundCount
            let rowsBeforeAnswer = removeCount(in: try stateSnapshot(fixture.store))
            let reply: Data
            if legacyClose {
                reply = try JSONSerialization.data(withJSONObject: [
                    "v": 1, "outcome": "closed", "closedReason": "legacy",
                    "incarnation": fixture.incarnation,
                    "prefRevision": try registrationPrefRevision(held.request),
                    "bindingRevision": try registrationBindingRevision(held.request),
                ] as [String: Any])
            } else {
                reply = try answer(
                    outcome: "applied", incarnation: fixture.incarnation,
                    secretHash: held.secretHash,
                    prefRevision: try registrationPrefRevision(held.request),
                    bindingRevision: try registrationBindingRevision(held.request))
            }
            fixture.environment.transport.completeForeground(at: held.index, status: 200, body: reply)
            wait(for: [held.completion], timeout: 3)
            drain(fixture.store)

            guard case .success(let result)? = held.outcome.result else {
                XCTFail("delayed native registration did not complete")
                continue
            }
            XCTAssertEqual(result["confirmed"] as? Bool, false)
            let after = try stateSnapshot(fixture.store)
            if scenario == .current {
                XCTAssertEqual(result["reopen"] as? Bool, true)
                let reopened = try XCTUnwrap(result["incarnation"] as? Int64)
                XCTAssertGreaterThan(reopened, fixture.incarnation)
                let active = try XCTUnwrap(after["active"] as? [String: Any])
                XCTAssertEqual(active["incarnation"] as? Int64, reopened)
            } else {
                XCTAssertEqual(result["reopen"] as? Bool, false)
                XCTAssertTrue(result["incarnation"] is NSNull)
            }
            XCTAssertTrue(try fixture.environment.credentials.readInstallation(account: fixture.account) == held.originalItem)
            XCTAssertTrue(confirmationId(in: after) == beforeConfirmation)
            XCTAssertEqual(removeCount(in: after), rowsBeforeAnswer)
            XCTAssertEqual(fixture.environment.transport.foregroundCount, foregroundBeforeAnswer)
            XCTAssertEqual(fixture.environment.transport.backgroundCount, backgroundBeforeAnswer)
        }
    }

    func testConfirmationDuringTimedForbiddenRecheckMakesSameItemRefusalStale() throws {
        let fixture = try openRegisterFixture(suffix: "same-item-reconfirmed-during-recheck")
        let environment = fixture.environment
        let store = fixture.store
        _ = try registerAndConfirm(
            store: store, environment: environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        let original = try XCTUnwrap(confirmationId(in: stateSnapshot(store)))
        let item = try XCTUnwrap(environment.credentials.readInstallation(account: fixture.account))
        try closeLogin(store: store, bootId: fixture.bootId, commitSeq: 2)
        let key = try removeKey(in: stateSnapshot(store), origin: currentOrigin)
        let sent = try sendRemove(fixture, channel: .background)
        let required = RequiredCounter(store, drain: drain)
        environment.credentials.failingReadsByAccount[fixture.account] = 1
        sent.answer(403, nil)
        XCTAssertTrue(environment.transport.waitForRefusalReadCount(1))

        let incarnation = try openLogin(
            store: store, bootId: fixture.bootId, commitSeq: 3,
            userId: "new-user", familyId: "new-family")
        let before = environment.transport.backgroundCount
        _ = try registerAndConfirm(
            store: store, environment: environment, incarnation: incarnation,
            generation: fixture.generation, bearer: "synthetic-reconfirmed-bearer")
        let current = try XCTUnwrap(confirmationId(in: stateSnapshot(store)))
        XCTAssertTrue(current != original)
        XCTAssertTrue(try environment.credentials.readInstallation(account: fixture.account) == item)
        XCTAssertTrue(environment.transport.backgroundKeys(after: before) == [key])

        // A newer confirmation invalidates the timer before it rereads the item.
        let reads = environment.credentials.installationReadCounts[fixture.account, default: 0]
        let foreground = environment.transport.foregroundCount
        XCTAssertTrue(environment.transport.runRefusalRead(at: 0))
        drainWake(store)
        XCTAssertEqual(environment.credentials.installationReadCounts[fixture.account, default: 0], reads)
        XCTAssertEqual(required.count, 0)
        XCTAssertTrue(confirmationId(in: try stateSnapshot(store)) == current)
        XCTAssertEqual(environment.transport.foregroundCount, foreground)
        XCTAssertTrue(environment.transport.backgroundKeys(after: before) == [key])
        XCTAssertTrue(try removeKey(in: stateSnapshot(store), origin: currentOrigin) == key)
    }

    func testColdForegroundRetryUsesDurableBackgroundStepForItsDelayAndFinalAttempt() throws {
        for backgroundCopies in [1, 7] {
            let (environment, originalStore, account, key, initial) = try keptBearerRemoveFixture(
                "cold-mixed-step-\(backgroundCopies)")
            try completeInitialCleanupAsClosed(initial, environment: environment, store: originalStore)

            let backgroundBefore = environment.transport.backgroundCount
            for offset in 0..<backgroundCopies {
                originalStore.testFlush(edge: false, viaBackground: true)
                drain(originalStore)
                _ = try XCTUnwrap(environment.transport.waitForBackgroundRequest(
                    after: backgroundBefore + offset, key: key))
            }
            XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(originalStore))), backgroundCopies)

            let coldStore = environment.makeStore()
            XCTAssertEqual(removeCount(in: try stateSnapshot(coldStore)), 1)
            let foregroundBefore = environment.transport.foregroundCount
            coldStore.testFlush(edge: false, viaBackground: false)
            drain(coldStore)
            let first = try XCTUnwrap(environment.transport.waitForForegroundRequest(
                after: foregroundBefore, path: "/api/v3/user/push-tokens/remove"))
            let authorization = try XCTUnwrap(first.request.value(forHTTPHeaderField: "Authorization"))
            XCTAssertTrue(authorization.hasPrefix("Bearer "))
            XCTAssertTrue(first.request.value(forHTTPHeaderField: "x-push-installation-secret") == nil)

            environment.credentials.failingReadAccounts.insert(account)
            environment.transport.completeForeground(at: first.index, status: 503, body: nil)
            drain(coldStore)
            let expectedDelay: TimeInterval = backgroundCopies == 1 ? 30 : 1920
            XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, [expectedDelay])
            XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(coldStore))), backgroundCopies)

            XCTAssertTrue(environment.transport.runForegroundRetry(at: 0))
            drain(coldStore)
            let last = try XCTUnwrap(environment.transport.waitForForegroundRequest(
                after: first.index + 1, path: "/api/v3/user/push-tokens/remove"))
            XCTAssertTrue(last.request.value(forHTTPHeaderField: "Authorization") == authorization)
            XCTAssertEqual(environment.transport.foregroundCount, foregroundBefore + 2)
            if backgroundCopies == 7 {
                environment.transport.completeForeground(at: last.index, status: 503, body: nil)
                drain(coldStore)
                XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, [1920])
                XCTAssertEqual(environment.transport.foregroundCount, foregroundBefore + 2)
            }
            XCTAssertEqual(removeCount(in: try stateSnapshot(coldStore)), 1)
            XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(coldStore))), backgroundCopies)
        }
    }

    func testAReplacementBetweenTransientForbiddenRechecksMakesTheOlderRefusalStale() throws {
        for channel in RemoveChannel.allCases {
            let fixture = try openRegisterFixture(suffix: "superseded-current-403-\(channel)")
            _ = try registerAndConfirm(
                store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
                generation: fixture.generation, bearer: "synthetic-bearer")
            try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
            let original = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
            let originalHash = sha256Hex(Data(original.dropFirst()))
            let sent = try sendRemove(fixture, channel: channel)
            let foreground = fixture.environment.transport.foregroundCount
            let background = fixture.environment.transport.backgroundCount
            let required = RequiredCounter(fixture.store, drain: drain)
            fixture.environment.credentials.failingReadsByAccount[fixture.account] = 2
            sent.answer(403, nil)

            XCTAssertTrue(fixture.environment.transport.waitForRefusalReadCount(1))
            XCTAssertTrue(fixture.environment.transport.runRefusalRead(at: 0))
            drain(fixture.store)
            XCTAssertTrue(fixture.environment.transport.waitForRefusalReadCount(1))
            let replacement = Data([0]) + Data(repeating: channel == .foreground ? 61 : 62, count: 32)
            try fixture.environment.credentials.updateInstallation(account: fixture.account, value: replacement)
            let replacementRead = expectation(description: "recheck observes replacement under this account")
            fixture.environment.credentials.nextSuccessfulRead = (fixture.account, replacementRead)
            XCTAssertTrue(fixture.environment.transport.runRefusalRead(at: 0))
            wait(for: [replacementRead], timeout: 3)
            drainWake(fixture.store)
            drain(fixture.store)

            XCTAssertEqual(required.count, 0)
            XCTAssertEqual(fixture.environment.transport.scheduledRefusalReadDelays, [1, 2])
            XCTAssertEqual(fixture.environment.transport.foregroundCount, foreground)
            XCTAssertEqual(fixture.environment.transport.backgroundCount, background)
            XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
            let readable = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
            XCTAssertTrue(sha256Hex(Data(readable.dropFirst())) == sha256Hex(Data(replacement.dropFirst())))
            XCTAssertTrue(sha256Hex(Data(readable.dropFirst())) != originalHash)
        }
    }

    /// With a usable installation secret the refused bearer is released, never
    /// reused, and the signed remove goes on bearerless and settles the row.
    func testAuthenticatedForbiddenRemoveReleasesTheBearerAndSettlesBearerless() throws {
        let (environment, store, account, key, authenticated) = try keptBearerRemoveFixture("kept-403-auth")
        let confirmed = try environment.credentials.installationSecretHash(account: account)
        let bearerAccount = try keptBearerAccount(store)
        XCTAssertNotNil(environment.credentials.readBearer(account: bearerAccount))
        let background = environment.transport.backgroundCount

        environment.transport.completeForeground(at: authenticated.index, status: 403, body: nil)
        drain(store)

        XCTAssertNil(environment.credentials.readBearer(account: bearerAccount))
        let released = try stateSnapshot(store)
        XCTAssertEqual(removeCount(in: released), 1)
        XCTAssertNil((released["removes"] as? [[String: Any]])?.first?["bearerAccount"])
        let bearerless = try XCTUnwrap(environment.transport.waitForBackgroundRequest(after: background, key: key))
        XCTAssertNil(bearerless.record.request.value(forHTTPHeaderField: "Authorization"))
        let header = try XCTUnwrap(bearerless.record.request.value(forHTTPHeaderField: "x-push-installation-secret"))
        XCTAssertEqual(try secretHeaderHash(header), confirmed)

        store.testDeliverBackground(
            description: bearerless.record.task.taskDescription, request: bearerless.record.request,
            responseURL: bearerless.record.request.url, status: 200,
            body: try answer(outcome: "applied", incarnation: 1))
        drain(store)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 0)
    }

    func testAuthenticatedForegroundRetriesStopAtEightSendsWithoutChargingAnUnsentBackgroundCopy() throws {
        let (environment, store, account, _, initial) = try keptBearerRemoveFixture("foreground-retry-budget")
        environment.credentials.failingReadAccounts.insert(account)
        let backgroundStart = environment.transport.backgroundCount
        let delays: [TimeInterval] = [30, 60, 120, 240, 480, 960, 1920]
        var currentIndex = initial.index

        for attempt in 0..<8 {
            environment.transport.completeForeground(at: currentIndex, status: 503, body: nil)
            drain(store)
            if attempt < 7 {
                XCTAssertTrue(environment.transport.waitForForegroundRetryCount(1))
                XCTAssertTrue(environment.transport.runForegroundRetry(at: 0))
                drain(store)
                let next = try XCTUnwrap(environment.transport.waitForForegroundRequest(
                    after: currentIndex + 1, path: "/api/v3/user/push-tokens/remove"))
                currentIndex = next.index
            }
        }

        XCTAssertEqual(environment.transport.foregroundCount, initial.index + 8)
        XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, delays)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)
        XCTAssertEqual(try XCTUnwrap(removeAttempts(in: stateSnapshot(store))), 0)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundStart)
    }

    func testForegroundRetryCallbackDoesNotSendAfterBackgroundAttemptsBecomeExhausted() throws {
        let (environment, store, _, _, initial) = try keptBearerRemoveFixture("foreground-retry-background-spent")
        environment.transport.completeForeground(at: initial.index, status: 503, body: nil)
        drain(store)
        XCTAssertTrue(environment.transport.waitForForegroundRetryCount(1))

        let foreground = environment.transport.foregroundCount
        XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, [30])
        store.testFlush(edge: false, viaBackground: true)
        drain(store)
        XCTAssertEqual(removeAttempts(in: try stateSnapshot(store)), 2)
        XCTAssertTrue(environment.transport.runForegroundRetry(at: 0))
        drain(store)
        XCTAssertEqual(environment.transport.foregroundCount, foreground)
        XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, [30, 60])

        for _ in 2..<8 { store.testFlush(edge: false, viaBackground: true) }
        drain(store)
        XCTAssertEqual(removeAttempts(in: try stateSnapshot(store)), 8)
        XCTAssertTrue(environment.transport.runForegroundRetry(at: 0))
        drain(store)
        XCTAssertEqual(environment.transport.foregroundCount, foreground)
        XCTAssertEqual(environment.transport.scheduledForegroundRetryDelays, [30, 60])
        XCTAssertEqual(removeAttempts(in: try stateSnapshot(store)), 8)
    }

    /// Without any usable installation secret nothing is released into nothing:
    /// the bearer and the journal stay.
    func testAuthenticatedForbiddenRemoveWithoutAUsableSecretKeepsTheBearerAndJournal() throws {
        let (environment, store, account, key, authenticated) = try keptBearerRemoveFixture("kept-403-nosecret")
        let bearerAccount = try keptBearerAccount(store)
        environment.credentials.removeInstallation(account: account)
        let background = environment.transport.backgroundCount

        environment.transport.completeForeground(at: authenticated.index, status: 403, body: nil)
        drain(store)

        XCTAssertNotNil(environment.credentials.readBearer(account: bearerAccount))
        let state = try stateSnapshot(store)
        XCTAssertEqual(removeCount(in: state), 1)
        XCTAssertNotNil((state["removes"] as? [[String: Any]])?.first?["bearerAccount"])
        XCTAssertNil(environment.transport.waitForBackgroundRequest(after: background, key: key, timeout: 0.3))
    }

    private func keptBearerAccount(_ store: PushBindingStore) throws -> String {
        let removes = try XCTUnwrap(try stateSnapshot(store)["removes"] as? [[String: Any]])
        return try XCTUnwrap(removes.first?["bearerAccount"] as? String)
    }

    func testBearerlessForbiddenRemoveOnARowThatKeepsABearerKeepsItAndDoesNotResetTheItem() throws {
        let (environment, store, account, key, _) = try keptBearerRemoveFixture("kept-403-bearerless")
        let start = environment.transport.backgroundCount
        store.testFlush(edge: false, viaBackground: true)
        drain(store)
        let bearerless = try XCTUnwrap(environment.transport.waitForBackgroundRequest(after: start, key: key))

        store.testDeliverBackground(
            description: bearerless.record.task.taskDescription, request: bearerless.record.request,
            responseURL: bearerless.record.request.url, status: 403, body: nil)
        drain(store)

        let state = try stateSnapshot(store)
        XCTAssertEqual(removeCount(in: state), 1)
        XCTAssertNotNil((state["removes"] as? [[String: Any]])?.first?["bearerAccount"])
        XCTAssertEqual(try environment.credentials.readInstallation(account: account)?.first, 1)
    }

    private func keptBearerRemoveFixture(_ suffix: String) throws -> (
        TestEnvironment, PushBindingStore, String, String, (index: Int, request: URLRequest, task: MemoryPushBindingTask)
    ) {
        let environment = TestEnvironment(origin: currentOrigin)
        let (store, bootId) = try bootStore(environment)
        let generation = try providerToken("provider-\(suffix)", store: store)
        let incarnation = try openLogin(
            store: store, bootId: bootId, commitSeq: 1, userId: "user-\(suffix)", familyId: "family-\(suffix)")
        try store.testOnQueue { store in
            _ = try store.stageCleanup(
                userId: "user-\(suffix)", familyId: "family-\(suffix)", bearer: "synthetic-bearer-\(suffix)")
        }
        _ = try registerAndConfirm(
            store: store, environment: environment, incarnation: incarnation, generation: generation,
            bearer: "synthetic-bearer-\(suffix)")
        let account = try installationAccount(store: store, origin: currentOrigin)
        try closeLogin(store: store, bootId: bootId, commitSeq: 2)
        let authenticated = try XCTUnwrap(environment.transport.waitForForegroundRequest(
            after: 0, path: "/api/v3/user/push-tokens/remove"))
        XCTAssertTrue(authenticated.request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true)
        let key = try removeKey(in: stateSnapshot(store), origin: currentOrigin)
        return (environment, store, account, key, authenticated)
    }

    private func completeInitialCleanupAsClosed(
        _ initial: (index: Int, request: URLRequest, task: MemoryPushBindingTask),
        environment: TestEnvironment, store: PushBindingStore
    ) throws {
        let backgroundBefore = environment.transport.backgroundCount
        environment.transport.completeForeground(
            at: initial.index, status: 200,
            body: try answer(outcome: "closed", incarnation: 1))
        drain(store)
        XCTAssertEqual(environment.transport.foregroundCount, initial.index + 1)
        XCTAssertEqual(environment.transport.backgroundCount, backgroundBefore)
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 1)
    }

    private func deliverForbidden(
        _ record: ControlledPushBindingTransport.BackgroundRecord, store: PushBindingStore
    ) {
        store.testDeliverBackground(
            description: record.task.taskDescription,
            request: record.request,
            responseURL: record.request.url,
            status: 403,
            body: nil)
        drain(store)
    }

    private func runThreeRefusalReads(environment: TestEnvironment, store: PushBindingStore) {
        for index in 0..<3 {
            XCTAssertTrue(environment.transport.waitForRefusalReadCount(1))
            XCTAssertEqual(environment.transport.scheduledRefusalReadDelays,
                           Array([1.0, 2.0, 4.0].prefix(index + 1)))
            XCTAssertTrue(environment.transport.runRefusalRead(at: 0))
            drain(store)
        }
        XCTAssertEqual(environment.transport.scheduledRefusalReadDelays, [1, 2, 4])
    }

    /// The next remove copy, on either session, after a stale answer.
    private func awaitRemoveRequest(
        _ fixture: RegisterFixture, key: String, foreground: Int, background: Int
    ) throws -> URLRequest {
        let transport = fixture.environment.transport
        for _ in 0..<6 {
            if let copy = transport.waitForBackgroundRequest(after: background, key: key, timeout: 0.5) {
                return copy.record.request
            }
            if let copy = transport.waitForForegroundRequest(
                after: foreground, path: "/api/v3/user/push-tokens/remove", timeout: 0.5) {
                return copy.request
            }
        }
        XCTFail("no remove copy was re-kicked")
        throw NSError(domain: "test-rekick", code: 1)
    }

    func testUnconfirmedCandidateStillHoldsPreferenceWrites() throws {
        let fixture = try openRegisterFixture(suffix: "prefs-held")
        let held = try holdRegister(fixture)
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
        drain(fixture.store)
        try fixture.store.testOnQueue { store in
            _ = try store.edit(incarnation: fixture.incarnation, userId: "user-prefs-held", set: ["done"])
        }
        let start = fixture.environment.transport.foregroundCount

        fixture.store.testFlush(edge: true, viaBackground: false)
        drain(fixture.store)

        XCTAssertNil(fixture.environment.transport.waitForForegroundRequest(
            after: start, path: "/api/v3/user/push-tokens/preferences", timeout: 0.3))
        try assertItemUnconfirmed(fixture, hash: held.secretHash)
    }

    // MARK: Installation item reads

    func testTransientKeychainReadFailureKeepsTheItemAndALaterReadSucceeds() throws {
        let (fixture, candidate) = try openFixtureWithUnansweredCandidate("transient-read")
        let before = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
        let start = fixture.environment.transport.foregroundCount

        fixture.environment.credentials.failingReads = 1
        let failed = registerResult(fixture)

        guard case .failure? = failed else { return XCTFail("a failed read must fail the register") }
        XCTAssertEqual(
            try fixture.environment.credentials.readInstallation(account: fixture.account), before)
        XCTAssertEqual(fixture.environment.transport.foregroundCount, start)

        let request = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        XCTAssertEqual(try registrationSecretHash(request), candidate)
        XCTAssertTrue(try installationItemIsConfirmed(fixture.environment.credentials, account: fixture.account))
    }

    private func reopenWithPendingRemoval(_ suffix: String) throws -> RegisterFixture {
        let (closed, _) = try closeWithUnansweredCandidate(suffix)
        let incarnation = try openLogin(
            store: closed.store, bootId: closed.bootId, commitSeq: 3,
            userId: "next-user", familyId: "next-family")
        return RegisterFixture(
            environment: closed.environment, store: closed.store, incarnation: incarnation,
            generation: closed.generation, account: closed.account, bootId: closed.bootId)
    }

    func testFailedConfirmationStateSaveDoesNotConfirmOrFlushAndNextRegisterRecovers() throws {
        let fixture = try reopenWithPendingRemoval("confirmation-save-failure")
        let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
        let held = try holdRegister(fixture)
        let foregroundBeforeAck = fixture.environment.transport.foregroundCount
        let backgroundBeforeAck = fixture.environment.transport.backgroundCount
        let required = RequiredCounter(fixture.store, drain: drain)
        let requiredBaseline = required.count
        fixture.environment.state.failNextSave()

        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: registrationPrefRevision(held.request),
            bindingRevision: registrationBindingRevision(held.request)))

        guard case .failure? = held.outcome.result else {
            return XCTFail("a failed confirmation state save must fail the register")
        }
        try assertItemUnconfirmed(fixture, hash: held.secretHash)
        XCTAssertTrue(confirmationId(in: try stateSnapshot(fixture.store)) == nil)
        XCTAssertEqual(required.count, requiredBaseline)
        XCTAssertEqual(fixture.environment.transport.foregroundCount, foregroundBeforeAck)
        XCTAssertEqual(fixture.environment.transport.backgroundCount, backgroundBeforeAck)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)

        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-retry-bearer")
        XCTAssertTrue(try installationItemIsConfirmed(
            fixture.environment.credentials, account: fixture.account))
        XCTAssertEqual(fixture.environment.transport.foregroundCount, foregroundBeforeAck + 1)
        XCTAssertEqual(fixture.environment.transport.backgroundKeys(after: backgroundBeforeAck), [key])
    }

    func testFailedConfirmationItemUpdateDoesNotReportOrFlushAndNextRegisterRecovers() throws {
        let fixture = try reopenWithPendingRemoval("confirmation-item-failure")
        let key = try removeKey(in: stateSnapshot(fixture.store), origin: currentOrigin)
        let held = try holdRegister(fixture)
        let foregroundBeforeAck = fixture.environment.transport.foregroundCount
        let backgroundBeforeAck = fixture.environment.transport.backgroundCount
        let required = RequiredCounter(fixture.store, drain: drain)
        let requiredBaseline = required.count
        fixture.environment.credentials.failingUpdateAccounts = [fixture.account]

        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: registrationPrefRevision(held.request),
            bindingRevision: registrationBindingRevision(held.request)))

        guard case .failure? = held.outcome.result else {
            return XCTFail("a failed confirmation item update must fail the register")
        }
        try assertItemUnconfirmed(fixture, hash: held.secretHash)
        XCTAssertTrue((try stateSnapshot(fixture.store))["confirmationId"] is String)
        XCTAssertEqual(required.count, requiredBaseline)
        XCTAssertEqual(fixture.environment.transport.foregroundCount, foregroundBeforeAck)
        XCTAssertEqual(fixture.environment.transport.backgroundCount, backgroundBeforeAck)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)

        fixture.environment.credentials.failingUpdateAccounts = []
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-retry-bearer")
        XCTAssertTrue(try installationItemIsConfirmed(
            fixture.environment.credentials, account: fixture.account))
        XCTAssertEqual(fixture.environment.transport.foregroundCount, foregroundBeforeAck + 1)
        XCTAssertEqual(fixture.environment.transport.backgroundKeys(after: backgroundBeforeAck), [key])
    }

    func testMissingInstallationItemIsCreatedForTheRegister() throws {
        let fixture = try openRegisterFixture(suffix: "missing-item")
        XCTAssertNil(try fixture.environment.credentials.readInstallation(account: fixture.account))

        let held = try holdRegister(fixture)

        let created = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
        XCTAssertEqual(created.count, 33)
        XCTAssertEqual(created.first, 0)
        XCTAssertEqual(sha256Hex(Data(created.dropFirst())), held.secretHash)
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
    }

    func testMalformedInstallationItemIsReplacedAndTheRegisterGoesOnTheReplacement() throws {
        let malformed: [(String, Data)] = [
            ("short", Data([0]) + Data(repeating: 3, count: 31)),
            ("long", Data([0]) + Data(repeating: 3, count: 33)),
            ("flag", Data([2]) + Data(repeating: 3, count: 32)),
            ("empty", Data()),
        ]
        for (name, bytes) in malformed {
            let fixture = try openRegisterFixture(suffix: "malformed-\(name)")
            try fixture.environment.credentials.addInstallation(account: fixture.account, value: bytes)

            let held = try holdRegister(fixture)

            let item = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
            XCTAssertNotEqual(item, bytes, name)
            XCTAssertEqual(item.count, 33, name)
            XCTAssertEqual(item.first, 0, name)
            XCTAssertEqual(sha256Hex(Data(item.dropFirst())), held.secretHash, name)
            XCTAssertNotEqual(held.secretHash, sha256Hex(Data(bytes.dropFirst())), name)
            fixture.environment.transport.failForeground(at: held.index)
            wait(for: [held.completion], timeout: 3)
        }
    }

    func testReplacedItemWithAFailedRegisterLeavesADurableRemoveOnTheReplacement() throws {
        let fixture = try openRegisterFixture(suffix: "replaced-failed")
        try fixture.environment.credentials.addInstallation(
            account: fixture.account, value: Data([2]) + Data(repeating: 3, count: 32))
        let held = try holdRegister(fixture)
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
        drain(fixture.store)
        try assertItemUnconfirmed(fixture, hash: held.secretHash)

        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)

        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.environment.makeStore())), 1)
        let sent = try sendRemove(fixture, channel: .background)
        try assertSentOnCandidate(sent, held.secretHash, fixture)
    }

    private func openFixtureWithUnansweredCandidate(_ suffix: String) throws -> (RegisterFixture, String) {
        let fixture = try openRegisterFixture(suffix: suffix)
        let held = try holdRegister(fixture)
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
        drain(fixture.store)
        try assertItemUnconfirmed(fixture, hash: held.secretHash)
        return (fixture, held.secretHash)
    }

    private func registerResult(_ fixture: RegisterFixture) -> Result<[String: Any], PushBindingStore.BindingError>? {
        let outcome = RegisterOutcome()
        let completion = expectation(description: "native register completion")
        fixture.store.testRegister(
            incarnation: fixture.incarnation, generation: fixture.generation, bearer: "synthetic-bearer"
        ) {
            outcome.result = $0
            completion.fulfill()
        }
        wait(for: [completion], timeout: 3)
        drain(fixture.store)
        return outcome.result
    }

    // MARK: Installation key selection and pin

    func testBootCreatesExactlyOneInstallationKeyWhenNoneIsListed() throws {
        let fixture = try openRegisterFixture(suffix: "boot-creates-key")

        XCTAssertEqual(fixture.environment.keys.createCount, 1)
        XCTAssertEqual(fixture.environment.keys.count(installationId: try installationId(fixture)), 1)
    }

    func testSelectionPrefersTheEnrolledHashThenTheLowestHashInAnyOrder() throws {
        let keys = try (0..<3).map { _ in try makeSoftwareKey() }
            .sorted { try keyHash(of: $0).lexicographicallyPrecedes(try keyHash(of: $1)) }
        let (lowest, middle, highest) = (keys[0], keys[1], keys[2])
        for order in [keys, Array(keys.reversed()), [middle, highest, lowest]] {
            let enrolled = try PushBindingStore.selectInstallationKey(order, enrolled: try keyHash(of: highest))
            XCTAssertEqual(enrolled.spki, try spkiDER(of: highest))
            let none = try PushBindingStore.selectInstallationKey(order, enrolled: nil)
            XCTAssertEqual(none.spki, try spkiDER(of: lowest))
        }
    }

    func testSelectionRefusesAPinThatNamesNoListedKeyInsteadOfFallingBack() throws {
        let keys = try (0..<2).map { _ in try makeSoftwareKey() }

        XCTAssertThrowsError(try PushBindingStore.selectInstallationKey(
            keys, enrolled: Data(SHA256.hash(data: Data("no such key".utf8)))))
    }

    func testSelectionFailsWhenAnyListedCandidateIsUnreadable() throws {
        let usable = try makeSoftwareKey()
        let notP256 = try makeSoftwareKey(bits: 384)

        XCTAssertThrowsError(try PushBindingStore.selectInstallationKey([usable, notP256], enrolled: nil))
        XCTAssertThrowsError(try PushBindingStore.selectInstallationKey(
            [notP256, usable], enrolled: try keyHash(of: usable)))
        XCTAssertThrowsError(try PushBindingStore.selectInstallationKey([], enrolled: nil))
    }

    func testRegisterAndJournaledRemoveAreSignedByTheSameKeyAndVerifyUnderTheAdvertisedKey() throws {
        let fixture = try openRegisterFixture(suffix: "same-key")
        let pair = try sortedKeyPair()
        // Exactly these two, highest first: the choice must not follow the listing.
        let baseline = try setCandidates([pair.higher, pair.lower], fixture)
        let held = try holdRegister(fixture)
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
        drain(fixture.store)
        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)

        let remove = try sendRemove(fixture, channel: .foreground)

        let registerBinding = try binding(of: held.request)
        let removeBinding = try binding(of: remove.request)
        let expected = try spkiDER(of: pair.lower).base64EncodedString()
        XCTAssertEqual(registerBinding["publicKey"] as? String, expected)
        XCTAssertEqual(removeBinding["publicKey"] as? String, expected)
        XCTAssertTrue(try signatureVerifies(registerBinding))
        XCTAssertTrue(try signatureVerifies(removeBinding))
        XCTAssertEqual(fixture.environment.keys.createCount, baseline)
    }

    func testJournaledRemoveIsSignedAgainNowNotWithTheSignatureStoredAtTheClose() throws {
        let (closed, candidate) = try closeWithUnansweredCandidate("resign")
        let environment = closed.environment
        let transport = environment.transport
        let closeCopy = try XCTUnwrap(transport.waitForUnansweredForegroundRequest(
            path: "/api/v3/user/push-tokens/remove"))
        transport.failForeground(at: closeCopy.index)
        drain(closed.store)
        let journaled = try XCTUnwrap(
            (try stateSnapshot(closed.store)["removes"] as? [[String: Any]])?.first)
        let stamp = try XCTUnwrap(journaled["stamp"] as? String)
        let stored = try XCTUnwrap(journaled["signature"] as? String)

        // A well-formed signature over the same stamp by a key the installation does not use:
        // anything the store sent from the journaled field would carry it.
        let foreign = try makeSoftwareKey()
        var signError: Unmanaged<CFError>?
        let foreignSignature = try XCTUnwrap(SecKeyCreateSignature(
            foreign, .ecdsaSignatureMessageX962SHA256,
            try XCTUnwrap(decodeBase64URL(stamp)) as CFData, &signError) as Data?)
        let tampered = base64URL(foreignSignature)
        XCTAssertNotEqual(tampered, stored)
        try environment.state.replaceJournaledRemoveSignature(with: tampered)

        // A relaunch reloads the tampered journal; the flush is the production request path.
        let (store, bootId) = try bootStore(environment)
        let fixture = RegisterFixture(
            environment: environment, store: store, incarnation: closed.incarnation,
            generation: closed.generation, account: closed.account, bootId: bootId)
        XCTAssertEqual(
            (try stateSnapshot(store)["removes"] as? [[String: Any]])?.first?["signature"] as? String, tampered)

        let sent = try sendRemove(fixture, channel: .foreground)
        let sentBinding = try binding(of: sent.request)

        XCTAssertEqual(sentBinding["stamp"] as? String, stamp)
        XCTAssertNotEqual(sentBinding["signature"] as? String, tampered)
        XCTAssertTrue(try signatureVerifies(sentBinding))
        var foreignBinding = sentBinding
        foreignBinding["signature"] = tampered
        XCTAssertFalse(try signatureVerifies(foreignBinding))
        let advertised = try XCTUnwrap(sentBinding["publicKey"] as? String)
        XCTAssertNotEqual(advertised, try spkiDER(of: foreign).base64EncodedString())

        sent.answer(200, try answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: candidate))
        XCTAssertEqual(removeCount(in: try stateSnapshot(store)), 0)
    }

    func testConfirmPinsTheKeyThatSignedTheConfirmingRequestAndTheRemoveKeepsUsingIt() throws {
        let fixture = try openRegisterFixture(suffix: "pin-signer")
        let installationId = try installationId(fixture)
        let pair = try sortedKeyPair()
        let first = pair.higher
        let baseline = try setCandidates([first], fixture)
        let held = try holdRegister(fixture)
        let heldBinding = try binding(of: held.request)
        XCTAssertEqual(heldBinding["publicKey"] as? String, try spkiDER(of: first).base64EncodedString())
        XCTAssertTrue(try signatureVerifies(heldBinding))
        // A key that sorts lower appears before the answer arrives.
        fixture.environment.keys.add(pair.lower, installationId: installationId)

        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: try registrationPrefRevision(held.request),
            bindingRevision: try registrationBindingRevision(held.request)))

        let pinAccount = try keyPinAccount(fixture)
        let pin = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: pinAccount))
        XCTAssertEqual(pin, try keyHash(of: first))
        XCTAssertEqual(pin.count, 32)

        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)
        let remove = try sendRemove(fixture, channel: .foreground)
        let removeBinding = try binding(of: remove.request)
        XCTAssertEqual(removeBinding["publicKey"] as? String, try spkiDER(of: first).base64EncodedString())
        XCTAssertTrue(try signatureVerifies(removeBinding))

        // The pin survives the unconfirm a 403 causes and is never rewritten.
        remove.answer(403, nil)
        XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: pinAccount), pin)
        XCTAssertEqual(fixture.environment.credentials.addedAccounts.filter { $0 == pinAccount }.count, 1)
        XCTAssertFalse(fixture.environment.credentials.updatedAccounts.contains(pinAccount))
        XCTAssertEqual(fixture.environment.keys.createCount, baseline)
    }

    func testRefusedRegisterAnswersNeverWriteThePin() throws {
        for (name, outcome, hashed) in [("wrong-hash", "applied", false), ("superseded", "superseded", true)] {
            let fixture = try openRegisterFixture(suffix: "no-pin-\(name)")
            let held = try holdRegister(fixture)

            try settle(held, fixture, body: answer(
                outcome: outcome, incarnation: fixture.incarnation,
                secretHash: hashed ? held.secretHash : String(repeating: "a", count: 64),
                prefRevision: try registrationPrefRevision(held.request),
                bindingRevision: try registrationBindingRevision(held.request)))

            XCTAssertNil(
                try fixture.environment.credentials.readInstallation(account: try keyPinAccount(fixture)), name)
            XCTAssertFalse(fixture.environment.credentials.addedAccounts.contains(try keyPinAccount(fixture)), name)
        }
    }

    func testNoPinSelectsTheLowestHashAndTheFirstConfirmWritesIt() throws {
        let fixture = try openRegisterFixture(suffix: "pin-absent")
        let pair = try sortedKeyPair()
        try setCandidates([pair.higher, pair.lower], fixture)
        let pinAccount = try keyPinAccount(fixture)
        XCTAssertNil(try fixture.environment.credentials.readInstallation(account: pinAccount))
        let held = try holdRegister(fixture)

        XCTAssertEqual(
            try binding(of: held.request)["publicKey"] as? String, try spkiDER(of: pair.lower).base64EncodedString())
        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: try registrationPrefRevision(held.request),
            bindingRevision: try registrationBindingRevision(held.request)))

        XCTAssertEqual(
            try fixture.environment.credentials.readInstallation(account: pinAccount), try keyHash(of: pair.lower))
    }

    func testPinnedKeyMissingMakesSigningUnavailableAndTheRemoveIsRetainedUntilItReturns() throws {
        let fixture = try openRegisterFixture(suffix: "pin-key-missing")
        let installationId = try installationId(fixture)
        let pinned = try makeSoftwareKey()
        // Exactly the target key: boot's own key is replaced, so it is the signer.
        let baseline = try setCandidates([pinned], fixture)
        let held = try holdRegister(fixture)
        let heldBinding = try binding(of: held.request)
        XCTAssertEqual(heldBinding["publicKey"] as? String, try spkiDER(of: pinned).base64EncodedString())
        XCTAssertTrue(try signatureVerifies(heldBinding))
        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: try registrationPrefRevision(held.request),
            bindingRevision: try registrationBindingRevision(held.request)))
        XCTAssertEqual(
            try fixture.environment.credentials.readInstallation(account: try keyPinAccount(fixture)),
            try keyHash(of: pinned))
        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)
        let transport = fixture.environment.transport
        // The close-time copy is failed, then the pinned key goes missing and another is listed.
        let first = try XCTUnwrap(transport.waitForUnansweredForegroundRequest(
            path: "/api/v3/user/push-tokens/remove"))
        transport.failForeground(at: first.index)
        drain(fixture.store)
        fixture.environment.keys.remove(pinned, installationId: installationId)
        fixture.environment.keys.add(try makeSoftwareKey(), installationId: installationId)
        let foreground = transport.foregroundCount
        let background = transport.backgroundCount

        fixture.store.testFlush(edge: true, viaBackground: false)
        fixture.store.testFlush(edge: true, viaBackground: true)
        drain(fixture.store)

        XCTAssertEqual(transport.foregroundCount, foreground)
        XCTAssertEqual(transport.backgroundCount, background)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
        XCTAssertEqual(fixture.environment.keys.createCount, baseline)

        fixture.environment.keys.add(pinned, installationId: installationId)
        let resumed = try sendRemove(fixture, channel: .foreground)
        let resumedBinding = try binding(of: resumed.request)
        XCTAssertEqual(resumedBinding["publicKey"] as? String, try spkiDER(of: pinned).base64EncodedString())
        XCTAssertTrue(try signatureVerifies(resumedBinding))
        XCTAssertEqual(fixture.environment.keys.createCount, baseline)
    }

    func testMalformedExistingPinSelectsTheLowestHashAndIsRepairedByTheConfirmedRegister() throws {
        for (name, value) in [("short", Data(repeating: 7, count: 5)), ("long", Data(repeating: 7, count: 33)),
                              ("empty", Data())] {
            let fixture = try openRegisterFixture(suffix: "pin-malformed-\(name)")
            let pair = try sortedKeyPair()
            let baseline = try setCandidates([pair.higher, pair.lower], fixture)
            let pinAccount = try keyPinAccount(fixture)
            try fixture.environment.credentials.addInstallation(account: pinAccount, value: value)
            let held = try holdRegister(fixture)
            XCTAssertEqual(
                try binding(of: held.request)["publicKey"] as? String,
                try spkiDER(of: pair.lower).base64EncodedString(), name)
            XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: pinAccount), value, name)

            try settle(held, fixture, body: answer(
                outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
                prefRevision: try registrationPrefRevision(held.request),
                bindingRevision: try registrationBindingRevision(held.request)))

            XCTAssertEqual(
                try fixture.environment.credentials.readInstallation(account: pinAccount),
                try keyHash(of: pair.lower), name)
            XCTAssertEqual(fixture.environment.keys.createCount, baseline, name)
            XCTAssertEqual(fixture.environment.credentials.updatedAccounts.filter { $0 == pinAccount }.count, 1, name)
            // Only the seed was added: the repair is an update, as SecItemAdd would refuse a duplicate.
            XCTAssertEqual(fixture.environment.credentials.addedAccounts.filter { $0 == pinAccount }.count, 1, name)
        }
    }

    func testWellFormedPinMatchingNoKeyFailsTheRegisterWithoutFallbackOrOverwrite() throws {
        let fixture = try openRegisterFixture(suffix: "pin-no-match")
        let baseline = try setCandidates([try makeSoftwareKey()], fixture)
        let pin = Data(SHA256.hash(data: Data("a deleted key".utf8)))
        let pinAccount = try keyPinAccount(fixture)
        try fixture.environment.credentials.addInstallation(account: pinAccount, value: pin)
        let sent = fixture.environment.transport.foregroundCount
        let updates = fixture.environment.credentials.updatedAccounts.count

        let failed = registerResult(fixture)

        guard case .failure? = failed else { return XCTFail("a pin that names no key must fail signing") }
        XCTAssertEqual(fixture.environment.transport.foregroundCount, sent)
        XCTAssertEqual(fixture.environment.keys.createCount, baseline)
        XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: pinAccount), pin)
        XCTAssertEqual(fixture.environment.credentials.updatedAccounts.count, updates)
    }

    func testDelayedConfirmationOfASecondRegisterByTheSameKeyLeavesTheWellFormedPinAlone() throws {
        let fixture = try openRegisterFixture(suffix: "pin-delayed-same")
        let key = try makeSoftwareKey()
        try setCandidates([key], fixture)
        let first = try holdRegister(fixture)
        let second = try holdRegister(fixture)
        let pinAccount = try keyPinAccount(fixture)

        try settle(first, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: first.secretHash,
            prefRevision: try registrationPrefRevision(first.request),
            bindingRevision: try registrationBindingRevision(first.request)))
        let pin = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: pinAccount))
        XCTAssertEqual(pin, try keyHash(of: key))
        try settle(second, fixture, body: answer(
            outcome: "replay", incarnation: fixture.incarnation, secretHash: second.secretHash,
            prefRevision: try registrationPrefRevision(second.request),
            bindingRevision: try registrationBindingRevision(second.request)))

        XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: pinAccount), pin)
        XCTAssertEqual(fixture.environment.credentials.addedAccounts.filter { $0 == pinAccount }.count, 1)
        XCTAssertFalse(fixture.environment.credentials.updatedAccounts.contains(pinAccount))
    }

    /// Defensive only: a conforming authn would not apply two registers that
    /// carry different keys for one installation. This fake does, to show the
    /// store still never rewrites a well-formed pin if a delayed answer for a
    /// request signed by another key arrives.
    func testDefensivelyADelayedConfirmationFromAnotherKeyNeverOverwritesTheWellFormedPin() throws {
        let fixture = try openRegisterFixture(suffix: "pin-delayed-other")
        let installationId = try installationId(fixture)
        let pair = try sortedKeyPair()
        let firstKey = pair.higher
        let lower = pair.lower
        try setCandidates([firstKey], fixture)
        let first = try holdRegister(fixture)
        let firstBinding = try binding(of: first.request)
        XCTAssertEqual(firstBinding["publicKey"] as? String, try spkiDER(of: firstKey).base64EncodedString())
        XCTAssertTrue(try signatureVerifies(firstBinding))
        fixture.environment.keys.add(lower, installationId: installationId)
        let second = try holdRegister(fixture)
        XCTAssertEqual(
            try binding(of: second.request)["publicKey"] as? String, try spkiDER(of: lower).base64EncodedString())
        let pinAccount = try keyPinAccount(fixture)

        try settle(first, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: first.secretHash,
            prefRevision: try registrationPrefRevision(first.request),
            bindingRevision: try registrationBindingRevision(first.request)))
        let pin = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: pinAccount))
        XCTAssertEqual(pin, try keyHash(of: firstKey))
        try settle(second, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: second.secretHash,
            prefRevision: try registrationPrefRevision(second.request),
            bindingRevision: try registrationBindingRevision(second.request)))

        XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: pinAccount), pin)
        XCTAssertFalse(fixture.environment.credentials.updatedAccounts.contains(pinAccount))
    }

    func testPinWriteFailureAfterAConfirmedRegisterLeavesTheConfirmationIntact() throws {
        let fixture = try openRegisterFixture(suffix: "pin-add-fails")
        let pinAccount = try keyPinAccount(fixture)
        fixture.environment.credentials.failingAddAccounts = [pinAccount]
        let held = try holdRegister(fixture)

        try settle(held, fixture, body: answer(
            outcome: "applied", incarnation: fixture.incarnation, secretHash: held.secretHash,
            prefRevision: try registrationPrefRevision(held.request),
            bindingRevision: try registrationBindingRevision(held.request)))

        XCTAssertTrue(try installationItemIsConfirmed(fixture.environment.credentials, account: fixture.account))
        XCTAssertNil(try fixture.environment.credentials.readInstallation(account: pinAccount))
    }

    func testTransientKeyListFailureCreatesNoKeyAndFailsTheRegisterUntouched() throws {
        let fixture = try openRegisterFixture(suffix: "key-list-fails")
        let installationId = try installationId(fixture)
        let held = try holdRegister(fixture)
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
        drain(fixture.store)
        let before = fixture.environment.keys.count(installationId: installationId)
        let item = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
        let sent = fixture.environment.transport.foregroundCount

        fixture.environment.keys.failingReads = 1
        let failed = registerResult(fixture)

        guard case .failure? = failed else { return XCTFail("an unreadable key list must fail the register") }
        XCTAssertEqual(fixture.environment.keys.count(installationId: installationId), before)
        XCTAssertEqual(fixture.environment.transport.foregroundCount, sent)
        XCTAssertEqual(try fixture.environment.credentials.readInstallation(account: fixture.account), item)

        let request = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        XCTAssertEqual(
            try binding(of: request)["publicKey"] as? String,
            try binding(of: held.request)["publicKey"] as? String)
    }

    func testUnreadablePinFailsSigningWithoutFallingBackToAnotherKey() throws {
        let fixture = try openRegisterFixture(suffix: "pin-unreadable")
        let baseline = try setCandidates([try makeSoftwareKey()], fixture)
        fixture.environment.credentials.failingReadAccounts = [try keyPinAccount(fixture)]
        let sent = fixture.environment.transport.foregroundCount

        let failed = registerResult(fixture)

        guard case .failure? = failed else { return XCTFail("an unreadable pin must fail the register") }
        XCTAssertEqual(fixture.environment.transport.foregroundCount, sent)
        XCTAssertEqual(fixture.environment.keys.createCount, baseline)
    }

    // MARK: Register wire body and stale generation

    func testRegisterWireBodyCarriesTheTokenAndMutedSetOfItsSignedStamp() throws {
        let fixture = try openRegisterFixture(suffix: "wire-body")
        try fixture.store.testOnQueue { store in
            _ = try store.edit(incarnation: fixture.incarnation, userId: "user-wire-body", set: ["done"])
        }
        let held = try holdRegister(fixture)

        let body = try XCTUnwrap(
            JSONSerialization.jsonObject(with: try XCTUnwrap(held.request.httpBody)) as? [String: Any])
        let stamp = try registrationStamp(held.request)
        XCTAssertEqual(body["token"] as? String, stamp["token"] as? String)
        XCTAssertEqual(body["mutedSeverities"] as? [String], ["done"])
        XCTAssertEqual(body["mutedSeverities"] as? [String], stamp["mutedSeverities"] as? [String])
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
    }

    func testRegisterForAStaleGenerationIsRefusedAtStampTime() throws {
        let fixture = try openRegisterFixture(suffix: "stale-generation")
        _ = try providerToken("provider-rotated", store: fixture.store)
        let sent = fixture.environment.transport.foregroundCount
        let outcome = RegisterOutcome()
        let completion = expectation(description: "native register completion")

        fixture.store.testRegister(
            incarnation: fixture.incarnation, generation: fixture.generation, bearer: "synthetic-bearer"
        ) {
            outcome.result = $0
            completion.fulfill()
        }
        wait(for: [completion], timeout: 3)
        drain(fixture.store)

        guard case .success(let value)? = outcome.result else { return XCTFail("the register must settle") }
        XCTAssertTrue(value["request"] is NSNull)
        XCTAssertEqual(value["confirmed"] as? Bool, false)
        XCTAssertEqual(fixture.environment.transport.foregroundCount, sent)
    }

    /// Boot has already created one key for the installation. Replaces the
    /// candidate set with exactly `keys` and returns the creation count to hold.
    @discardableResult
    private func setCandidates(_ keys: [SecKey], _ fixture: RegisterFixture) throws -> Int {
        fixture.environment.keys.replaceAll(keys, installationId: try installationId(fixture))
        return fixture.environment.keys.createCount
    }

    /// Two keys ordered by their SPKI hash.
    private func sortedKeyPair() throws -> (lower: SecKey, higher: SecKey) {
        let keys = try (0..<2).map { _ in try makeSoftwareKey() }
            .sorted { try keyHash(of: $0).lexicographicallyPrecedes(try keyHash(of: $1)) }
        return (keys[0], keys[1])
    }

    private func installationId(_ fixture: RegisterFixture) throws -> String {
        try XCTUnwrap(try stateSnapshot(fixture.store)["installationId"] as? String)
    }

    private func keyPinAccount(_ fixture: RegisterFixture) throws -> String {
        let origin = fixture.environment.origin.value
        return "installation-key-v2-" + sha256Hex(Data("\(origin)\n\(try installationId(fixture))".utf8))
    }

    private func binding(of request: URLRequest) throws -> [String: Any] {
        let body = try XCTUnwrap(request.httpBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        return try XCTUnwrap(object["binding"] as? [String: Any])
    }

    private func signatureVerifies(_ binding: [String: Any]) throws -> Bool {
        let key = try P256.Signing.PublicKey(derRepresentation: try XCTUnwrap(
            Data(base64Encoded: try XCTUnwrap(binding["publicKey"] as? String))))
        let signature = try P256.Signing.ECDSASignature(derRepresentation: try XCTUnwrap(
            decodeBase64URL(try XCTUnwrap(binding["signature"] as? String))))
        let stamp = try XCTUnwrap(decodeBase64URL(try XCTUnwrap(binding["stamp"] as? String)))
        return key.isValidSignature(signature, for: stamp)
    }

    private enum RemoveChannel: CaseIterable { case foreground, background }

    private struct SentRemove {
        let request: URLRequest
        let marker: String?
        let answer: (Int, Data?) -> Void
    }

    private final class RequiredCounter {
        private let lock = NSLock()
        private var value = 0

        init(_ store: PushBindingStore, drain: (PushBindingStore) -> Void) {
            install(on: store, drain: drain)
        }

        func install(on store: PushBindingStore, drain: (PushBindingStore) -> Void) {
            store.setRegistrationRequired { [self] in
                lock.lock()
                value += 1
                lock.unlock()
            }
            drain(store)
        }

        var count: Int {
            lock.lock()
            defer { lock.unlock() }
            return value
        }
    }

    /// A register that never got an answer leaves its candidate unconfirmed,
    /// then the login closes and journals its remove.
    private func closeWithUnansweredCandidate(_ suffix: String) throws -> (RegisterFixture, String) {
        let fixture = try openRegisterFixture(suffix: suffix)
        let held = try holdRegister(fixture)
        fixture.environment.transport.failForeground(at: held.index)
        wait(for: [held.completion], timeout: 3)
        drain(fixture.store)
        guard case .success(let value)? = held.outcome.result else {
            XCTFail("native registration did not complete")
            return (fixture, held.secretHash)
        }
        XCTAssertEqual(value["confirmed"] as? Bool, false)
        try assertItemUnconfirmed(fixture, hash: held.secretHash)
        try closeLogin(store: fixture.store, bootId: fixture.bootId, commitSeq: 2)
        drain(fixture.store)
        XCTAssertEqual(removeCount(in: try stateSnapshot(fixture.store)), 1)
        return (fixture, held.secretHash)
    }

    private func sendRemove(_ fixture: RegisterFixture, channel: RemoveChannel) throws -> SentRemove {
        let transport = fixture.environment.transport
        let store = fixture.store
        switch channel {
        case .foreground:
            store.testFlush(edge: false, viaBackground: false)
            drain(store)
            let record = try XCTUnwrap(transport.waitForUnansweredForegroundRequest(
                path: "/api/v3/user/push-tokens/remove"))
            return SentRemove(request: record.request, marker: nil) { status, body in
                transport.completeForeground(at: record.index, status: status, body: body)
                self.drain(store)
            }
        case .background:
            let key = try removeKey(in: stateSnapshot(store), origin: fixture.environment.origin.value)
            let start = transport.backgroundCount
            store.testFlush(edge: false, viaBackground: true)
            drain(store)
            return try backgroundRemove(fixture, key: key, after: start)
        }
    }

    private func backgroundRemove(_ fixture: RegisterFixture, key: String, after start: Int) throws -> SentRemove {
        let store = fixture.store
        let attempt = try XCTUnwrap(fixture.environment.transport.waitForBackgroundRequest(after: start, key: key))
        let record = attempt.record
        return SentRemove(request: record.request, marker: taskAttemptMarker(record.task.taskDescription)) {
            status, body in
            store.testDeliverBackground(
                description: record.task.taskDescription, request: record.request,
                responseURL: record.request.url, status: status, body: body)
            self.drain(store)
        }
    }

    /// A retryable answer keeps the row and the item, and hands the next
    /// charged background copy of the same candidate to the OS.
    private func assertRetriedOnTheCandidate(
        _ fixture: RegisterFixture, channel: RemoveChannel, since: Int, candidate: String
    ) throws {
        let state = try stateSnapshot(fixture.store)
        XCTAssertEqual(removeCount(in: state), 1)
        XCTAssertEqual(removeAttempts(in: state), channel == .background ? 2 : 1)
        try assertItemUnconfirmed(fixture, hash: candidate)
        let key = try removeKey(in: state, origin: fixture.environment.origin.value)
        let retried = try backgroundRemove(fixture, key: key, after: since)
        try assertSentOnCandidate(retried, candidate, fixture)
    }

    private func assertSentOnCandidate(_ sent: SentRemove, _ candidate: String, _ fixture: RegisterFixture) throws {
        XCTAssertEqual(
            sent.request.url?.absoluteString, "\(fixture.environment.origin.value)/api/v3/user/push-tokens/remove")
        XCTAssertNil(sent.request.value(forHTTPHeaderField: "Authorization"))
        let header = try XCTUnwrap(sent.request.value(forHTTPHeaderField: "x-push-installation-secret"))
        XCTAssertEqual(try secretHeaderHash(header), candidate)
        if let marker = sent.marker { XCTAssertTrue(marker.contains(candidate), marker) }
    }

    private func assertItemUnconfirmed(_ fixture: RegisterFixture, hash: String) throws {
        let item = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
        XCTAssertEqual(item.first, 0)
        XCTAssertEqual(sha256Hex(Data(item.dropFirst())), hash)
    }

    private func removeAttempts(in state: [String: Any]) -> Int? {
        (state["removes"] as? [[String: Any]])?.first?["attempts"] as? Int
    }

    private final class RegisterOutcome {
        var result: Result<[String: Any], PushBindingStore.BindingError>?
    }

    private struct RegisterFixture {
        let environment: TestEnvironment
        let store: PushBindingStore
        let incarnation: Int64
        let generation: Int64
        let account: String
        let bootId: String
    }

    private struct HeldRegister {
        let index: Int
        let request: URLRequest
        let secretHash: String
        let outcome: RegisterOutcome
        let completion: XCTestExpectation
        let foregroundCount: Int
        let originalItem: Data
    }

    private func openRegisterFixture(suffix: String) throws -> RegisterFixture {
        let environment = TestEnvironment(origin: currentOrigin)
        let (store, bootId) = try bootStore(environment)
        let generation = try providerToken("provider-\(suffix)", store: store)
        let incarnation = try openLogin(
            store: store, bootId: bootId, commitSeq: 1, userId: "user-\(suffix)", familyId: "family-\(suffix)")
        let account = try installationAccount(store: store, origin: environment.origin.value)
        return RegisterFixture(
            environment: environment, store: store, incarnation: incarnation, generation: generation,
            account: account, bootId: bootId)
    }

    private func holdRegister(_ fixture: RegisterFixture) throws -> HeldRegister {
        let start = fixture.environment.transport.foregroundCount
        let outcome = RegisterOutcome()
        let completion = expectation(description: "native register completion")
        fixture.store.testRegister(
            incarnation: fixture.incarnation, generation: fixture.generation, bearer: "synthetic-bearer"
        ) {
            outcome.result = $0
            completion.fulfill()
        }
        let record = try XCTUnwrap(fixture.environment.transport.waitForForegroundRequest(
            after: start, path: "/api/v3/user/push-tokens"))
        let item = try XCTUnwrap(try fixture.environment.credentials.readInstallation(account: fixture.account))
        return HeldRegister(
            index: record.index, request: record.request,
            secretHash: try registrationSecretHash(record.request), outcome: outcome,
            completion: completion, foregroundCount: fixture.environment.transport.foregroundCount,
            originalItem: item)
    }

    private func settle(_ held: HeldRegister, _ fixture: RegisterFixture, body: Data) throws {
        fixture.environment.transport.completeForeground(at: held.index, status: 200, body: body)
        wait(for: [held.completion], timeout: 3)
        drain(fixture.store)
    }

    /// The reply is refused by one guard alone: the incarnation, status and
    /// identity are valid, the item is unconfirmed, and nothing follows it.
    private func assertRefused(_ held: HeldRegister, _ fixture: RegisterFixture, itemBytes: Data) throws {
        guard case .success(let value)? = held.outcome.result else {
            return XCTFail("native registration did not complete")
        }
        XCTAssertEqual(value["confirmed"] as? Bool, false)
        XCTAssertEqual(value["reopen"] as? Bool, false)
        XCTAssertTrue(value["incarnation"] is NSNull)
        XCTAssertEqual(
            try fixture.environment.credentials.readInstallation(account: fixture.account), itemBytes)
        XCTAssertEqual(itemBytes.first, 0)
        XCTAssertEqual(fixture.environment.transport.foregroundCount, held.foregroundCount)
    }

    private func assertControlRegisterConfirms(_ fixture: RegisterFixture) throws {
        _ = try registerAndConfirm(
            store: fixture.store, environment: fixture.environment, incarnation: fixture.incarnation,
            generation: fixture.generation, bearer: "synthetic-bearer")
        XCTAssertTrue(try installationItemIsConfirmed(fixture.environment.credentials, account: fixture.account))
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

    private func confirmationId(in state: [String: Any]) -> UUID? {
        guard let value = state["confirmationId"] as? String else { return nil }
        return UUID(uuidString: value)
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
        ParsedPushTaskDescription(description)?.marker
    }

    private func taskDescription(_ description: String?, replacingMarker marker: String) -> String? {
        guard let description, var parts = ParsedPushTaskDescription.parts(description) else { return nil }
        parts[2] = marker
        return parts.joined(separator: "|")
    }

    private func drain(_ store: PushBindingStore) {
        let completion = expectation(description: "push binding queue drained")
        store.testDrain { completion.fulfill() }
        wait(for: [completion], timeout: 3)
    }

    private func drainWake(_ store: PushBindingStore) {
        let completion = expectation(description: "push binding wake drained")
        store.testWakeDrained { completion.fulfill() }
        wait(for: [completion], timeout: 5)
    }

    func testExactInt64AcceptsOnlyFiniteIntegersInTheJavaScriptSafeRange() {
        let safe = 9_007_199_254_740_991.0
        let accepted: [(Double, Int64)] = [
            (0, 0), (-0.0, 0), (1, 1), (-1, -1), (42, 42),
            (safe, 9_007_199_254_740_991), (-safe, -9_007_199_254_740_991),
        ]
        for (value, expected) in accepted {
            XCTAssertEqual(PushBindingPlugin.exactInt64(value), expected, "\(value)")
        }

        let rejected: [Double] = [
            safe + 2, -safe - 2, 1e19, -1e19, 1e30, Double.greatestFiniteMagnitude,
            Double.infinity, -Double.infinity, Double.nan,
            1.5, -0.5, 0.1, 4_503_599_627_370_495.5,
        ]
        for value in rejected {
            XCTAssertNil(PushBindingPlugin.exactInt64(value), "\(value)")
        }

        // CFBooleans are NSNumbers too; only genuine 0 and 1 numbers are integers.
        XCTAssertNil(PushBindingPlugin.exactInt64(NSNumber(value: true)))
        XCTAssertNil(PushBindingPlugin.exactInt64(NSNumber(value: false)))
        XCTAssertEqual(PushBindingPlugin.exactInt64(NSNumber(value: 0)), 0)
        XCTAssertEqual(PushBindingPlugin.exactInt64(NSNumber(value: 1)), 1)
    }
}

private struct ParsedPushTaskDescription {
    let version: String
    let marker: String
    let confirmationId: UUID?

    init?(_ description: String?) {
        guard let description,
              let parts = Self.parts(description) else { return nil }
        version = parts[0]
        marker = parts[2]
        confirmationId = parts.count == 5 ? UUID(uuidString: parts[4]) : nil
    }

    static func parts(_ description: String) -> [String]? {
        let parts = description.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        if parts.count == 4, parts[0] == "v2",
           (parts[1].hasPrefix("remove:") || parts[1].hasPrefix("prefs:")),
           !parts[2].isEmpty, UUID(uuidString: parts[3]) != nil {
            return parts
        }
        if parts.count == 5, parts[0] == "v3", parts[1].hasPrefix("remove:"), !parts[2].isEmpty,
           UUID(uuidString: parts[3]) != nil, UUID(uuidString: parts[4]) != nil {
            return parts
        }
        return nil
    }
}

private final class TestEnvironment {
    let state = MemoryPushBindingState()
    let credentials = MemoryPushBindingCredentials()
    let keys = MemoryPushBindingKeys()
    let transport = ControlledPushBindingTransport()
    let origin: MutablePushBindingOrigin

    init(origin: String) {
        self.origin = MutablePushBindingOrigin(value: origin)
    }

    func makeStore() -> PushBindingStore {
        PushBindingStore(
            testState: state,
            testCredentials: credentials,
            testKeys: keys,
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
    private var failingSaves = 0

    func load() throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }

    func saveAtomically(_ data: Data) throws {
        lock.lock()
        defer { lock.unlock() }
        if failingSaves > 0 {
            failingSaves -= 1
            throw NSError(domain: "test-state-save", code: 1)
        }
        stored = data
    }

    func failNextSave() {
        lock.lock()
        defer { lock.unlock() }
        failingSaves += 1
    }

    func replaceJournaledRemoveSignature(with signature: String) throws {
        lock.lock()
        defer { lock.unlock() }
        guard let stored,
              var state = try JSONSerialization.jsonObject(with: stored) as? [String: Any],
              var removes = state["removes"] as? [[String: Any]], !removes.isEmpty else {
            throw NSError(domain: "test-state-fixture", code: 2)
        }
        for index in removes.indices { removes[index]["signature"] = signature }
        state["removes"] = removes
        self.stored = try JSONSerialization.data(withJSONObject: state)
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

private let testSpkiHeader = Data([
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01,
    0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
])

private func makeSoftwareKey(bits: Int = 256, type: CFString = kSecAttrKeyTypeECSECPrimeRandom) throws -> SecKey {
    let attributes: [String: Any] = [kSecAttrKeyType as String: type, kSecAttrKeySizeInBits as String: bits]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
        throw NSError(domain: "test-software-key", code: 1)
    }
    return key
}

/// The 91-byte SPKI of a P-256 key, as the store advertises it.
private func spkiDER(of key: SecKey) throws -> Data {
    guard let pub = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(pub, nil) as Data? else {
        throw NSError(domain: "test-software-key", code: 2)
    }
    return testSpkiHeader + raw
}

private func keyHash(of key: SecKey) throws -> Data {
    Data(SHA256.hash(data: try spkiDER(of: key)))
}

/// Software keys under an installation's tag, listed in the order given.
private final class MemoryPushBindingKeys: PushBindingKeys {
    private let lock = NSRecursiveLock()
    private var stored: [String: [SecKey]] = [:]
    private(set) var createCount = 0
    var failingReads = 0

    func keys(installationId: String) throws -> [SecKey] {
        lock.lock()
        defer { lock.unlock() }
        if failingReads > 0 {
            failingReads -= 1
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecInteractionNotAllowed))
        }
        return stored[installationId] ?? []
    }

    func create(installationId: String) throws -> SecKey {
        lock.lock()
        defer { lock.unlock() }
        createCount += 1
        let key = try makeSoftwareKey()
        stored[installationId, default: []].append(key)
        return key
    }

    func add(_ key: SecKey, installationId: String) {
        lock.lock()
        defer { lock.unlock() }
        stored[installationId, default: []].append(key)
    }

    /// Makes `keys` the exact candidate set, in the order given.
    func replaceAll(_ keys: [SecKey], installationId: String) {
        lock.lock()
        defer { lock.unlock() }
        stored[installationId] = keys
    }

    func remove(_ key: SecKey, installationId: String) {
        lock.lock()
        defer { lock.unlock() }
        stored[installationId]?.removeAll { $0 == key }
    }

    func count(installationId: String) -> Int {
        lock.lock()
        defer { lock.unlock() }
        return stored[installationId]?.count ?? 0
    }
}

private final class MemoryPushBindingCredentials: PushBindingCredentials {
    private let lock = NSRecursiveLock()
    private var installations: [String: Data] = [:]
    private var bearers: [String: String] = [:]
    /// Reads that fail like a Keychain status error before the item is read.
    var failingReads = 0
    var failingReadsByAccount: [String: Int] = [:]
    /// Accounts whose reads or adds fail like a Keychain status error.
    var failingReadAccounts: Set<String> = []
    var failingAddAccounts: Set<String> = []
    var failingUpdateAccounts: Set<String> = []
    private(set) var addedAccounts: [String] = []
    private(set) var updatedAccounts: [String] = []
    private(set) var installationReadCounts: [String: Int] = [:]
    var nextSuccessfulRead: (account: String, observed: XCTestExpectation)?

    func readInstallation(account: String) throws -> Data? {
        lock.lock()
        defer { lock.unlock() }
        installationReadCounts[account, default: 0] += 1
        if failingReadAccounts.contains(account) {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecInteractionNotAllowed))
        }
        if let remaining = failingReadsByAccount[account], remaining > 0 {
            failingReadsByAccount[account] = remaining - 1
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecInteractionNotAllowed))
        }
        if failingReads > 0 {
            failingReads -= 1
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecInteractionNotAllowed))
        }
        if let next = nextSuccessfulRead, account == next.account {
            nextSuccessfulRead = nil
            next.observed.fulfill()
        }
        return installations[account]
    }

    func addInstallation(account: String, value: Data) throws {
        lock.lock()
        defer { lock.unlock() }
        if failingAddAccounts.contains(account) {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecInteractionNotAllowed))
        }
        guard installations[account] == nil else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecDuplicateItem))
        }
        addedAccounts.append(account)
        installations[account] = value
    }

    func updateInstallation(account: String, value: Data) throws {
        lock.lock()
        defer { lock.unlock() }
        if failingUpdateAccounts.contains(account) {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecInteractionNotAllowed))
        }
        guard installations[account] != nil else {
            throw NSError(domain: "test-installation-item", code: 1)
        }
        updatedAccounts.append(account)
        installations[account] = value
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
    private var answeredForeground: Set<Int> = []
    private var backgroundRecords: [BackgroundRecord] = []
    private var foregroundRetries: [(delay: TimeInterval, retry: () -> Void)] = []
    private var refusalReads: [(delay: TimeInterval, retry: () -> Void)] = []
    private var foregroundRetryHistory: [TimeInterval] = []
    private var refusalReadHistory: [TimeInterval] = []

    func scheduleForegroundRetry(after delay: TimeInterval, _ retry: @escaping () -> Void) {
        condition.lock()
        foregroundRetries.append((delay, retry))
        foregroundRetryHistory.append(delay)
        condition.broadcast()
        condition.unlock()
    }

    func scheduleRefusalRead(after delay: TimeInterval, _ retry: @escaping () -> Void) {
        condition.lock()
        refusalReads.append((delay, retry))
        refusalReadHistory.append(delay)
        condition.broadcast()
        condition.unlock()
    }

    var scheduledForegroundRetryDelays: [TimeInterval] {
        condition.lock()
        defer { condition.unlock() }
        return foregroundRetryHistory
    }

    var scheduledRefusalReadDelays: [TimeInterval] {
        condition.lock()
        defer { condition.unlock() }
        return refusalReadHistory
    }

    func runForegroundRetry(at index: Int) -> Bool {
        condition.lock()
        guard foregroundRetries.indices.contains(index) else {
            condition.unlock()
            return false
        }
        let retry = foregroundRetries.remove(at: index).retry
        condition.unlock()
        retry()
        return true
    }

    func runRefusalRead(at index: Int) -> Bool {
        condition.lock()
        guard refusalReads.indices.contains(index) else {
            condition.unlock()
            return false
        }
        let retry = refusalReads.remove(at: index).retry
        condition.unlock()
        retry()
        return true
    }

    func waitForForegroundRetryCount(_ count: Int, timeout: TimeInterval = 3) -> Bool {
        condition.lock()
        defer { condition.unlock() }
        let deadline = Date().addingTimeInterval(timeout)
        while foregroundRetries.count < count {
            if !condition.wait(until: deadline) { return false }
        }
        return true
    }

    func waitForRefusalReadCount(_ count: Int, timeout: TimeInterval = 3) -> Bool {
        condition.lock()
        defer { condition.unlock() }
        let deadline = Date().addingTimeInterval(timeout)
        while refusalReads.count < count {
            if !condition.wait(until: deadline) { return false }
        }
        return true
    }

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
        guard let description,
              let parts = ParsedPushTaskDescription.parts(description) else { return nil }
        return parts[1]
    }

    /// A request sent before the caller looked, that no answer has settled yet.
    func waitForUnansweredForegroundRequest(path: String, timeout: TimeInterval = 3)
        -> (index: Int, request: URLRequest, task: MemoryPushBindingTask)?
    {
        condition.lock()
        defer { condition.unlock() }
        let deadline = Date().addingTimeInterval(timeout)
        while true {
            if let index = foregroundRecords.indices.first(where: {
                !answeredForeground.contains($0) && foregroundRecords[$0].request.url?.path == path
            }) {
                return (index, foregroundRecords[index].request, foregroundRecords[index].task)
            }
            if !condition.wait(until: deadline) { return nil }
        }
    }

    func failForeground(at index: Int) {
        condition.lock()
        answeredForeground.insert(index)
        let record = foregroundRecords[index]
        condition.unlock()
        record.completion(nil, nil, NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet))
    }

    func completeForeground(at index: Int, status: Int, body: Data?) {
        condition.lock()
        answeredForeground.insert(index)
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
