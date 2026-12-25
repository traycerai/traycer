import Foundation
import Network

/// The in-app proxy one opened host page talks through (`HostPageViewModule.swift`).
/// It listens on a random 127.0.0.1 port and admits only the web view that holds
/// its credentials, which must arrive in Proxy-Authorization. A connection
/// without them gets a 407; a CONNECT may then try again on the same
/// connection, as WebKit does, up to `maxChallenges` times, and any other
/// request is closed. It forwards only loopback
/// authorities (any port); anything else is refused. Each admitted connection
/// becomes one `Connection`, whose bytes the JS side carries to the host over a
/// tunnel stream. A copy of
/// `clients/mobile/ios/App/App/HostPageProxy.swift`.
final class HostPageProxy {
    static let sliceBytes = 16 * 1024
    /// Slices handed to the bridge and not yet acknowledged, per connection.
    static let bridgeWindow = 8
    static let maxHeadBytes = 64 * 1024
    /// A connection must be admitted by then, however slowly it sends, 407s included.
    static let headDeadline: DispatchTimeInterval = .seconds(15)
    /// Connections not yet admitted: still sending a head, or answering a 407.
    static let maxAdmitting = 16
    /// 407s a CONNECT may get and stay open; the next failure closes it.
    static let maxChallenges = 2

    struct Target: Equatable {
        let host: String
        let port: Int

        var isLoopback: Bool {
            host == "localhost" || host.hasSuffix(".localhost") || host == "127.0.0.1" || host == "[::1]"
        }
    }

    struct Events {
        let connection: (Connection) -> Void
        let data: (Connection, Data) -> Void
        let end: (Connection) -> Void
        let closed: (Connection, Bool) -> Void
    }

    let queue = DispatchQueue(label: "ai.traycer.host-page-proxy")
    let user: String
    let password: String
    private let realm: String
    private let expectedAuthorization: String
    private let listener: NWListener
    private let events: Events
    private var connections: [Int: Connection] = [:]
    /// Accepted connections whose first head is not read yet, each with its deadline.
    private var admitting: [ObjectIdentifier: (connection: NWConnection, deadline: DispatchWorkItem)] = [:]
    private var closed = false

    /// Process-wide, so a connection id never repeats across views.
    private static let idLock = NSLock()
    private static var nextId = 1

    init(events: Events) throws {
        self.events = events
        user = try HostPageProxy.randomToken(16)
        password = try HostPageProxy.randomToken(32)
        realm = "traycer-" + (try HostPageProxy.randomToken(8))
        expectedAuthorization = "Basic " + Data("\(user):\(password)".utf8).base64EncodedString()
        // IPv4 loopback only, where the web view's proxy settings point.
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    /// Starts listening; `ready` gets the port, or nil when the listener could not start.
    func start(ready: @escaping (UInt16?) -> Void) {
        var reported = false
        // One-shot: the handler, and what `ready` holds, go once it has reported.
        listener.stateUpdateHandler = { [weak self] state in
            guard let self, !reported else { return }
            switch state {
            case .ready:
                reported = true
                self.listener.stateUpdateHandler = nil
                ready(self.listener.port?.rawValue)
            case .failed, .cancelled:
                reported = true
                self.listener.stateUpdateHandler = nil
                ready(nil)
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.admit(connection)
        }
        listener.start(queue: queue)
    }

    /// Closes the listener, every connection it admitted and every one still sending its head.
    func close(completion: (() -> Void)? = nil) {
        queue.async {
            defer {
                if let completion { DispatchQueue.main.async(execute: completion) }
            }
            guard !self.closed else { return }
            self.closed = true
            self.listener.stateUpdateHandler = nil
            self.listener.newConnectionHandler = nil
            self.listener.cancel()
            for pending in self.admitting.values {
                pending.deadline.cancel()
                pending.connection.cancel()
            }
            self.admitting.removeAll()
            let open = Array(self.connections.values)
            self.connections.removeAll()
            for connection in open {
                connection.reset()
            }
        }
    }

    fileprivate func isAuthorized(_ value: String?) -> Bool {
        guard let value else { return false }
        let given = Array(value.trimmingCharacters(in: .whitespaces).utf8)
        let expected = Array(expectedAuthorization.utf8)
        guard given.count == expected.count else { return false }
        var difference: UInt8 = 0
        for index in 0..<given.count {
            difference |= given[index] ^ expected[index]
        }
        return difference == 0
    }

    private func endAdmission(_ key: ObjectIdentifier) {
        admitting.removeValue(forKey: key)?.deadline.cancel()
    }

    fileprivate func forget(_ connection: Connection, orderly: Bool) {
        connections.removeValue(forKey: connection.id)
        events.closed(connection, orderly)
    }

    private func admit(_ nw: NWConnection) {
        guard !closed, admitting.count < HostPageProxy.maxAdmitting else {
            nw.cancel()
            return
        }
        let key = ObjectIdentifier(nw)
        let deadline = DispatchWorkItem { [weak self] in
            self?.admitting.removeValue(forKey: key)?.connection.cancel()
        }
        admitting[key] = (nw, deadline)
        queue.asyncAfter(deadline: .now() + HostPageProxy.headDeadline, execute: deadline)
        nw.start(queue: queue)
        readHead(nw, buffer: Data(), challenges: 0)
    }

    /// Reads `nw`'s first head (or the one after a 407) and admits it, answers
    /// 407 and reads the next one on the same connection, or closes it.
    /// WebKit sends the proxy credential only after a 407, and on the same
    /// connection, so a 407 keeps it open.
    private func readHead(_ nw: NWConnection, buffer: Data, challenges: Int) {
        let key = ObjectIdentifier(nw)
        // The deadline or `close` already ended it.
        guard admitting[key] != nil else {
            nw.cancel()
            return
        }
        guard let headEnd = buffer.range(of: Data("\r\n\r\n".utf8)) else {
            guard buffer.count <= HostPageProxy.maxHeadBytes else {
                endAdmission(key)
                nw.cancel()
                return
            }
            nw.receive(minimumIncompleteLength: 1, maximumLength: HostPageProxy.sliceBytes) { [weak self] data, _, isComplete, error in
                guard let self else { return }
                var buffer = buffer
                if let data { buffer.append(data) }
                if error != nil || (isComplete && buffer.range(of: Data("\r\n\r\n".utf8)) == nil) {
                    self.endAdmission(key)
                    nw.cancel()
                    return
                }
                self.readHead(nw, buffer: buffer, challenges: challenges)
            }
            return
        }
        guard headEnd.upperBound - buffer.startIndex <= HostPageProxy.maxHeadBytes,
              let head = RequestHead(Data(buffer[buffer.startIndex..<headEnd.upperBound]))
        else {
            endAdmission(key)
            nw.cancel()
            return
        }
        let challenge = "Proxy-Authenticate: Basic realm=\"\(realm)\"\r\n"
        guard isAuthorized(head.header("proxy-authorization")) else {
            // Only a CONNECT, which has no body, can carry on; and only once more.
            guard head.isConnect, challenges < HostPageProxy.maxChallenges else {
                endAdmission(key)
                HostPageProxy.respondAndClose(nw, status: "407 Proxy Authentication Required", headers: challenge)
                return
            }
            let rest = Data(buffer[headEnd.upperBound...])
            let reply = "HTTP/1.1 407 Proxy Authentication Required\r\n\(challenge)Content-Length: 0\r\n\r\n"
            nw.send(content: Data(reply.utf8), completion: .contentProcessed { [weak self] error in
                guard let self, error == nil else {
                    self?.endAdmission(key)
                    nw.cancel()
                    return
                }
                self.readHead(nw, buffer: rest, challenges: challenges + 1)
            })
            return
        }
        endAdmission(key)
        guard let target = head.target, target.isLoopback, !closed else {
            HostPageProxy.respondAndClose(nw, status: "403 Forbidden", headers: "")
            return
        }
        HostPageProxy.idLock.lock()
        let id = HostPageProxy.nextId
        HostPageProxy.nextId += 1
        HostPageProxy.idLock.unlock()
        // A CONNECT forwards what follows its head; a plain request is
        // re-written from its own head on.
        let forward = head.isConnect ? Data(buffer[headEnd.upperBound...]) : buffer
        let connection = Connection(id: id, proxy: self, nw: nw, target: target, isConnect: head.isConnect, initial: forward)
        connections[id] = connection
        events.connection(connection)
    }

    static func respondAndClose(_ nw: NWConnection, status: String, headers: String) {
        let response = "HTTP/1.1 \(status)\r\n\(headers)Content-Length: 0\r\nConnection: close\r\n\r\n"
        nw.send(content: Data(response.utf8), completion: .contentProcessed { _ in nw.cancel() })
    }

    private struct RandomUnavailable: Error {}

    private static func randomToken(_ bytes: Int) throws -> String {
        var raw = [UInt8](repeating: 0, count: bytes)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes, &raw) == errSecSuccess else {
            throw RandomUnavailable()
        }
        return raw.map { String(format: "%02x", $0) }.joined()
    }

    /// One admitted proxy connection. Every method runs on `proxyQueue`.
    final class Connection {
        private enum Outbound {
            case open
            case draining
            case sendingEnd
            case ended
        }

        let id: Int
        let target: Target
        let proxyQueue: DispatchQueue
        private weak var proxy: HostPageProxy?
        private let nw: NWConnection
        private let isConnect: Bool
        private var rewriter: RequestRewriter
        private var pendingInitial: Data?
        private var started = false
        private var finished = false
        private var inboundEnded = false
        private var outbound = Outbound.open
        private var pendingWrites = 0
        private var unacknowledged = 0
        private var paused = false

        fileprivate init(id: Int, proxy: HostPageProxy, nw: NWConnection, target: Target, isConnect: Bool, initial: Data) {
            self.id = id
            self.proxy = proxy
            self.proxyQueue = proxy.queue
            self.nw = nw
            self.target = target
            self.isConnect = isConnect
            self.pendingInitial = initial
            self.rewriter = RequestRewriter(target: target, isConnect: isConnect) { [weak proxy] value in
                proxy?.isAuthorized(value) ?? false
            }
        }

        /// The tunnel to the host is open: answer a CONNECT and start reading.
        func accept() {
            guard !started, !finished else { return }
            started = true
            if isConnect {
                write(Data("HTTP/1.1 200 Connection Established\r\n\r\n".utf8)) { [weak self] written in
                    guard let self, written else { return }
                    self.process(self.takeInitial(), isComplete: false)
                }
            } else {
                process(takeInitial(), isComplete: false)
            }
        }

        /// Bytes from the host; `done` gets whether they reached the page's socket.
        func write(_ data: Data, done: @escaping (Bool) -> Void) {
            guard !finished, outbound == .open else {
                done(false)
                return
            }
            pendingWrites += 1
            nw.send(content: data, completion: .contentProcessed { [weak self] error in
                guard let self, !self.finished else {
                    done(false)
                    return
                }
                self.pendingWrites -= 1
                done(error == nil)
                if error != nil {
                    self.reset()
                } else {
                    self.sendEndIfDrained()
                }
            })
        }

        /// The host half-closed.
        func endOutbound() {
            guard !finished, outbound == .open else { return }
            outbound = .draining
            sendEndIfDrained()
        }

        private func sendEndIfDrained() {
            guard !finished, outbound == .draining, pendingWrites == 0 else { return }
            outbound = .sendingEnd
            nw.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [weak self] error in
                guard let self, !self.finished else { return }
                if error != nil {
                    self.reset()
                    return
                }
                self.outbound = .ended
                if self.inboundEnded { self.finish(orderly: true) }
            })
        }

        /// The bridge drained `slices` slices this side handed it.
        func consumed(_ slices: Int) {
            unacknowledged = max(0, unacknowledged - slices)
            if paused, unacknowledged < HostPageProxy.bridgeWindow {
                paused = false
                receiveNext()
            }
        }

        func reset() {
            finish(orderly: false)
        }

        private func takeInitial() -> Data {
            let data = pendingInitial ?? Data()
            pendingInitial = nil
            return data
        }

        private func receiveNext() {
            guard !finished, !inboundEnded else { return }
            nw.receive(minimumIncompleteLength: 1, maximumLength: HostPageProxy.sliceBytes) { [weak self] data, _, isComplete, error in
                guard let self, !self.finished else { return }
                if error != nil {
                    self.reset()
                    return
                }
                self.process(data ?? Data(), isComplete: isComplete)
            }
        }

        private func process(_ bytes: Data, isComplete: Bool) {
            let out: Data
            do {
                out = try rewriter.feed(bytes)
            } catch {
                reset()
                return
            }
            // The window is checked per receive, not per slice: one receive's
            // output (a read, plus a request head the rewriter held back from
            // earlier reads, up to the head limit) can pass it by a few slices.
            var offset = out.startIndex
            while offset < out.endIndex {
                let end = min(offset + HostPageProxy.sliceBytes, out.endIndex)
                unacknowledged += 1
                proxy?.events.data(self, Data(out[offset..<end]))
                offset = end
            }
            if isComplete {
                inboundEnded = true
                if let proxy { proxy.events.end(self) }
                if outbound == .ended { finish(orderly: true) }
                return
            }
            if unacknowledged < HostPageProxy.bridgeWindow {
                receiveNext()
            } else {
                paused = true
            }
        }

        private func finish(orderly: Bool) {
            guard !finished else { return }
            finished = true
            nw.cancel()
            proxy?.forget(self, orderly: orderly)
        }
    }
}

/// One HTTP request head as the web view sent it to the proxy.
struct RequestHead {
    private static let fieldWhitespace = CharacterSet(charactersIn: " \t")

    let method: String
    let requestTarget: String
    let version: String
    let headers: [(String, String)]

    init?(_ bytes: Data) {
        guard let text = String(data: bytes, encoding: .isoLatin1) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        let requestLine = lines[0].split(separator: " ", omittingEmptySubsequences: false)
        guard requestLine.count == 3 else { return nil }
        method = String(requestLine[0])
        requestTarget = String(requestLine[1])
        version = String(requestLine[2])
        var headers: [(String, String)] = []
        for line in lines.dropFirst() where !line.isEmpty {
            guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { return nil }
            headers.append((
                line[..<colon].trimmingCharacters(in: Self.fieldWhitespace),
                line[line.index(after: colon)...].trimmingCharacters(in: Self.fieldWhitespace)
            ))
        }
        self.headers = headers
    }

    var isConnect: Bool { method.uppercased() == "CONNECT" }

    func header(_ lowerName: String) -> String? {
        headers.first { $0.0.lowercased() == lowerName }?.1
    }

    var target: HostPageProxy.Target? {
        if isConnect { return RequestHead.parseAuthority(requestTarget, defaultPort: nil) }
        guard requestTarget.lowercased().hasPrefix("http://") else { return nil }
        let rest = requestTarget.dropFirst("http://".count)
        let authority = rest.firstIndex(of: "/").map { rest[..<$0] } ?? rest
        return RequestHead.parseAuthority(String(authority), defaultPort: 80)
    }

    /// The head as the origin server must see it: origin-form, no proxy headers.
    func originForm() -> Data {
        let rest = requestTarget.dropFirst("http://".count)
        let path = rest.firstIndex(of: "/").map { String(rest[$0...]) } ?? "/"
        var out = "\(method) \(path) \(version)\r\n"
        for (name, value) in headers {
            let lower = name.lowercased()
            if lower == "proxy-authorization" || lower == "proxy-connection" { continue }
            out += "\(name): \(value)\r\n"
        }
        out += "\r\n"
        // Every scalar came from the Latin-1 request or an ASCII delimiter.
        return Data(out.unicodeScalars.map { UInt8($0.value) })
    }

    var contentLength: Int? {
        guard let value = header("content-length") else { return 0 }
        return Int(value)
    }

    var isChunked: Bool { header("transfer-encoding")?.lowercased().contains("chunked") ?? false }
    var upgrades: Bool { header("upgrade") != nil }

    static func parseAuthority(_ authority: String, defaultPort: Int?) -> HostPageProxy.Target? {
        let host: Substring
        var portText: Substring?
        if authority.hasPrefix("[") {
            guard let close = authority.firstIndex(of: "]") else { return nil }
            host = authority[...close]
            let after = authority.index(after: close)
            if after < authority.endIndex {
                guard authority[after] == ":" else { return nil }
                portText = authority[authority.index(after: after)...]
            }
        } else if let colon = authority.lastIndex(of: ":") {
            host = authority[..<colon]
            portText = authority[authority.index(after: colon)...]
        } else {
            host = Substring(authority)
        }
        var port = defaultPort
        if let portText {
            guard let parsed = Int(portText) else { return nil }
            port = parsed
        }
        guard let port, !host.isEmpty, port > 0, port <= 65535 else { return nil }
        return HostPageProxy.Target(host: host.lowercased(), port: port)
    }
}

/// Re-writes what the web view sends a proxy connection into what the origin
/// server must see: each request head to origin-form, bodies through as they
/// are. One connection carries one target; a request for another one, or
/// without the credentials, fails the connection. A CONNECT, or a request that
/// upgrades, turns the rest of the connection into a raw pipe.
struct RequestRewriter {
    private static let maxChunkLineBytes = 8192

    private enum Phase {
        case head
        case body(remaining: Int)
        case chunkSize
        case chunkData(remaining: Int)
        case trailer
        case raw
    }

    struct Failure: Error {}

    private let target: HostPageProxy.Target
    private let isAuthorized: (String?) -> Bool
    private var phase: Phase
    private var pending = Data()

    init(target: HostPageProxy.Target, isConnect: Bool, isAuthorized: @escaping (String?) -> Bool) {
        self.target = target
        self.isAuthorized = isAuthorized
        phase = isConnect ? .raw : .head
    }

    mutating func feed(_ bytes: Data) throws -> Data {
        pending.append(bytes)
        var out = Data()
        while true {
            switch phase {
            case .raw:
                out.append(pending)
                pending = Data()
                return out
            case .head:
                guard let end = pending.range(of: Data("\r\n\r\n".utf8)) else {
                    if pending.count > HostPageProxy.maxHeadBytes { throw Failure() }
                    return out
                }
                guard end.upperBound - pending.startIndex <= HostPageProxy.maxHeadBytes,
                      let head = RequestHead(Data(pending[pending.startIndex..<end.upperBound])),
                      isAuthorized(head.header("proxy-authorization")),
                      head.target == target,
                      let length = head.contentLength, length >= 0
                else { throw Failure() }
                pending = Data(pending[end.upperBound...])
                out.append(head.originForm())
                if head.upgrades {
                    phase = .raw
                } else if head.isChunked {
                    phase = .chunkSize
                } else if length > 0 {
                    phase = .body(remaining: length)
                }
            case .body(let remaining):
                if pending.isEmpty { return out }
                let take = min(remaining, pending.count)
                out.append(pending.prefix(take))
                pending = Data(pending.dropFirst(take))
                phase = remaining == take ? .head : .body(remaining: remaining - take)
            case .chunkSize:
                guard let line = try takeLine() else { return out }
                out.append(line)
                let text = String(decoding: line.dropLast(2), as: UTF8.self)
                let sizeText = text.split(separator: ";", maxSplits: 1).first.map(String.init) ?? ""
                guard let size = Int(sizeText.trimmingCharacters(in: .whitespaces), radix: 16),
                      size >= 0, size <= Int.max - 2
                else {
                    throw Failure()
                }
                phase = size == 0 ? .trailer : .chunkData(remaining: size + 2)
            case .chunkData(let remaining):
                if pending.isEmpty { return out }
                let take = min(remaining, pending.count)
                out.append(pending.prefix(take))
                pending = Data(pending.dropFirst(take))
                phase = remaining == take ? .chunkSize : .chunkData(remaining: remaining - take)
            case .trailer:
                guard let line = try takeLine() else { return out }
                out.append(line)
                if line.count == 2 { phase = .head }
            }
        }
    }

    /// The next line, CRLF included, or nil until it has fully arrived.
    private mutating func takeLine() throws -> Data? {
        guard let end = pending.range(of: Data("\r\n".utf8)) else {
            if pending.count >= Self.maxChunkLineBytes { throw Failure() }
            return nil
        }
        guard end.upperBound - pending.startIndex <= Self.maxChunkLineBytes else { throw Failure() }
        let line = Data(pending[pending.startIndex..<end.upperBound])
        pending = Data(pending[end.upperBound...])
        return line
    }
}
