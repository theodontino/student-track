import CryptoKit
import Foundation
import Network
import Security

final class BridgeHost {
    static let serviceType = "_studenttrack._tcp"

    private let queue = DispatchQueue(label: "student-track.step-bridge-host")
    private let node: NodeBridgeClient
    private var timer: DispatchSourceTimer?
    private var listener: NWListener?
    private var activeConnections: [ObjectIdentifier: FramedConnection] = [:]
    private var pairedSecret: PairedSecret?
    private var pairingCode: String?
    private var pairingId: String?
    private var pairingDeadline: Date?
    private var pairingFailureCount = 0
    private var receiveEnabled = false
    private var phase = "idle"
    private var localNetwork = "unknown"
    private var errorCode: String?
    private var pairingVersion = 0
    private var cancelPairingVersion = 0
    private var forgetPairingVersion = 0
    private var didLoadInitialControl = false

    init(baseURL: URL, token: String) {
        self.node = NodeBridgeClient(baseURL: baseURL, token: token)
        self.pairedSecret = BridgeKeychain.load()
    }

    func start() {
        queue.async { [self] in
            if let secret = pairedSecret { startPairedListener(secret) }
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now(), repeating: 1)
            timer.setEventHandler { [weak self] in self?.pollControl() }
            timer.resume()
            self.timer = timer
        }
    }

    private func pollControl() {
        expirePairingIfNeeded()
        node.request(path: "/api/step-bridge/host/control") { [weak self] result in
            guard let self else { return }
            queue.async {
                switch result {
                case .failure:
                    self.reportStatus()
                case .success(let response):
                    guard response.status == 200, let object = response.object else {
                        self.reportStatus()
                        return
                    }
                    self.applyControl(object)
                    self.reportStatus()
                }
            }
        }
    }

    private func applyControl(_ object: [String: Any]) {
        let nextPairing = (object["pairingVersion"] as? NSNumber)?.intValue ?? pairingVersion
        let nextCancel = (object["cancelPairingVersion"] as? NSNumber)?.intValue ?? cancelPairingVersion
        let nextForget = (object["forgetPairingVersion"] as? NSNumber)?.intValue ?? forgetPairingVersion
        receiveEnabled = object["receiveEnabled"] as? Bool ?? receiveEnabled

        if !didLoadInitialControl {
            pairingVersion = nextPairing
            cancelPairingVersion = nextCancel
            forgetPairingVersion = nextForget
            didLoadInitialControl = true
            return
        }
        if nextForget != forgetPairingVersion {
            forgetPairingVersion = nextForget
            forgetPairing()
        }
        if nextCancel != cancelPairingVersion {
            cancelPairingVersion = nextCancel
            cancelPairing()
        }
        if nextPairing != pairingVersion {
            pairingVersion = nextPairing
            startPairing()
        }
    }

    private func reportStatus() {
        var report: [String: Any] = [
            "phase": phase,
            "paired": pairedSecret != nil,
            "localNetwork": localNetwork,
        ]
        if let pairingCode { report["pairingCode"] = pairingCode }
        if let pairId = pairedSecret?.pairId { report["pairId"] = pairId }
        if let errorCode { report["errorCode"] = errorCode }
        node.request(path: "/api/step-bridge/host/control", method: "POST", body: report) { _ in }
    }

    private func startPairing() {
        stopListener()
        do {
            let code = try randomCode()
            let identifier = UUID().uuidString.lowercased()
            pairingCode = code
            pairingId = identifier
            pairingDeadline = Date().addingTimeInterval(5 * 60)
            pairingFailureCount = 0
            phase = "pairing"
            errorCode = nil
            let psk = Data(SHA256.hash(data: Data("\(identifier):\(code)".utf8)))
            try startListener(psk: psk, identity: Data(identifier.utf8), mode: "pairing")
        } catch {
            phase = "error"
            errorCode = "pairing_start_failed"
        }
    }

    private func cancelPairing() {
        pairingCode = nil
        pairingId = nil
        pairingDeadline = nil
        pairingFailureCount = 0
        stopListener()
        if let secret = pairedSecret {
            startPairedListener(secret)
        } else {
            phase = "idle"
            errorCode = nil
        }
    }

    private func forgetPairing() {
        stopListener()
        do {
            try BridgeKeychain.delete()
            pairedSecret = nil
            pairingCode = nil
            pairingId = nil
            pairingDeadline = nil
            pairingFailureCount = 0
            phase = "idle"
            errorCode = nil
        } catch {
            phase = "error"
            errorCode = "keychain_delete_failed"
        }
    }

    private func startPairedListener(_ secret: PairedSecret) {
        pairingCode = nil
        pairingId = nil
        pairingDeadline = nil
        pairingFailureCount = 0
        phase = "idle"
        errorCode = nil
        do {
            try startListener(psk: secret.key, identity: Data(secret.pairId.utf8), mode: "paired")
        } catch {
            phase = "error"
            errorCode = "listener_start_failed"
        }
    }

    private func startListener(psk: Data, identity: Data, mode: String) throws {
        let listener = try NWListener(using: bridgeTLSParameters(psk: psk, identity: identity), on: .any)
        var txt: [String: Data] = [
            "v": Data("1".utf8),
            "role": Data("mac".utf8),
            "mode": Data(mode.utf8),
        ]
        if let pairingId { txt["pairingId"] = Data(pairingId.utf8) }
        if let pairId = pairedSecret?.pairId { txt["pairId"] = Data(pairId.utf8) }
        listener.service = NWListener.Service(
            name: "Student Track",
            type: Self.serviceType,
            domain: nil,
            txtRecord: NetService.data(fromTXTRecord: txt)
        )
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            self.queue.async {
                switch state {
                case .ready:
                    self.localNetwork = "ready"
                    self.phase = mode == "pairing" ? "pairing" : "ready"
                    self.errorCode = nil
                case .waiting:
                    self.localNetwork = "unknown"
                    self.phase = "error"
                    self.errorCode = "local_network_waiting"
                case .failed:
                    self.localNetwork = "unknown"
                    self.phase = "error"
                    self.errorCode = "local_network_failed"
                case .cancelled:
                    break
                default:
                    break
                }
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            self?.accept(connection, mode: mode)
        }
        listener.start(queue: queue)
        self.listener = listener
    }

    private func stopListener() {
        listener?.cancel()
        listener = nil
        let connections = Array(activeConnections.values)
        activeConnections.removeAll()
        connections.forEach { $0.cancel() }
    }

    private func accept(_ connection: NWConnection, mode: String) {
        let framed = FramedConnection(connection)
        let identifier = ObjectIdentifier(framed)
        activeConnections[identifier] = framed
        framed.setCloseHandler { [weak self] in
            self?.queue.async {
                self?.activeConnections.removeValue(forKey: identifier)
            }
        }
        framed.start(on: queue) { [weak self, weak framed] ready in
            guard let self, let framed else { return }
            guard case .success = ready else {
                self.queue.async {
                    if mode == "pairing" { self.recordPairingFailure() }
                }
                framed.cancel()
                return
            }
            framed.receiveJSON { [weak self, weak framed] result in
                guard let self, let framed else { return }
                self.queue.async {
                    switch result {
                    case .failure:
                        framed.sendJSON(["kind": "error", "code": "invalid_message"]) {}
                    case .success(let message):
                        if mode == "pairing" { self.handlePairing(message, connection: framed) }
                        else { self.handlePaired(message, connection: framed) }
                    }
                }
            }
        }
    }

    private func handlePairing(_ message: [String: Any], connection: FramedConnection) {
        guard message["kind"] as? String == "pair",
              let pairingId,
              message["pairingId"] as? String == pairingId else {
            recordPairingFailure()
            connection.sendJSON(["kind": "error", "code": "pairing_mismatch"]) {}
            return
        }
        do {
            let secret = PairedSecret(pairId: UUID().uuidString.lowercased(), key: try randomBytes(count: 32))
            try BridgeKeychain.save(secret)
            pairedSecret = secret
            connection.sendJSON([
                "kind": "pair_accepted",
                "pairId": secret.pairId,
                "key": secret.key.base64EncodedString(),
                "serviceType": Self.serviceType,
            ]) { [weak self] in
                self?.queue.asyncAfter(deadline: .now() + 0.2) {
                    self?.stopListener()
                    self?.startPairedListener(secret)
                }
            }
        } catch {
            connection.sendJSON(["kind": "error", "code": "pairing_store_failed"]) {}
        }
    }

    private func handlePaired(_ message: [String: Any], connection: FramedConnection) {
        guard let secret = pairedSecret,
              message["pairId"] as? String == secret.pairId,
              let kind = message["kind"] as? String else {
            connection.sendJSON(["kind": "error", "code": "pairing_required"]) {}
            return
        }
        switch kind {
        case "pull_preset":
            node.request(path: "/api/step-bridge/host/outgoing") { result in
                switch result {
                case .success(let response) where response.status == 204:
                    connection.sendJSON(["kind": "none"]) {}
                case .success(let response) where response.status == 200:
                    guard let preset = response.object?["preset"] as? [String: Any] else {
                        connection.sendJSON(["kind": "error", "code": "invalid_node_response"]) {}
                        return
                    }
                    connection.sendJSON(["kind": "preset", "payload": preset]) {}
                default:
                    connection.sendJSON(["kind": "error", "code": "node_unavailable"]) {}
                }
            }
        case "preset_received":
            guard let transferId = message["transferId"] as? String,
                  let revision = (message["revision"] as? NSNumber)?.intValue else {
                connection.sendJSON(["kind": "error", "code": "invalid_message"]) {}
                return
            }
            node.request(path: "/api/step-bridge/host/outgoing", method: "POST", body: [
                "transferId": transferId,
                "revision": revision,
                "pairId": secret.pairId,
            ]) { result in
                if case .success(let response) = result, response.status == 200 {
                    connection.sendJSON(["kind": "ok"]) {}
                } else {
                    connection.sendJSON(["kind": "error", "code": "delivery_not_accepted"]) {}
                }
            }
        case "push_result":
            guard receiveEnabled else {
                connection.sendJSON(["kind": "error", "code": "receiving_disabled"]) {}
                return
            }
            guard let payload = message["payload"] as? [String: Any] else {
                connection.sendJSON(["kind": "error", "code": "invalid_message"]) {}
                return
            }
            node.request(path: "/api/step-bridge/host/results", method: "POST", body: payload) { result in
                if case .success(let response) = result,
                   [200, 202].contains(response.status),
                   let receipt = response.object {
                    connection.sendJSON(["kind": "receipt", "payload": receipt]) {}
                } else {
                    connection.sendJSON(["kind": "error", "code": "result_not_accepted"]) {}
                }
            }
        case "push_audio_segment":
            guard receiveEnabled else {
                connection.sendJSON(["kind": "error", "code": "receiving_disabled"]) {}
                return
            }
            guard let payload = message["payload"] as? [String: Any] else {
                connection.sendJSON(["kind": "error", "code": "invalid_message"]) {}
                return
            }
            node.request(path: "/api/step-bridge/host/audio", method: "POST", body: payload) { result in
                if case .success(let response) = result,
                   response.status == 200,
                   let receipt = response.object {
                    connection.sendJSON(["kind": "media_receipt", "payload": receipt]) {}
                } else {
                    connection.sendJSON(["kind": "error", "code": "audio_not_accepted"]) {}
                }
            }
        case "push_local_avatars":
            guard receiveEnabled else {
                connection.sendJSON(["kind": "error", "code": "receiving_disabled"]) {}
                return
            }
            guard let payload = message["payload"] as? [String: Any] else {
                connection.sendJSON(["kind": "error", "code": "invalid_message"]) {}
                return
            }
            node.request(path: "/api/step-bridge/host/photos", method: "POST", body: payload) { result in
                if case .success(let response) = result,
                   response.status == 200,
                   let receipt = response.object {
                    connection.sendJSON(["kind": "media_receipt", "payload": receipt]) {}
                } else {
                    connection.sendJSON(["kind": "error", "code": "photos_not_accepted"]) {}
                }
            }
        case "request_avatars":
            guard let payload = message["payload"] as? [String: Any] else {
                connection.sendJSON(["kind": "error", "code": "invalid_message"]) {}
                return
            }
            node.request(path: "/api/step-bridge/host/avatars", method: "POST", body: payload) { result in
                if case .success(let response) = result,
                   response.status == 200,
                   let batch = response.object {
                    connection.sendJSON(["kind": "avatar_batch", "payload": batch]) {}
                } else {
                    connection.sendJSON(["kind": "error", "code": "avatars_not_available"]) {}
                }
            }
        case "get_receipt":
            guard let transferId = message["transferId"] as? String,
                  let revision = (message["revision"] as? NSNumber)?.intValue,
                  let encodedId = transferId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else {
                connection.sendJSON(["kind": "error", "code": "invalid_message"]) {}
                return
            }
            node.request(path: "/api/step-bridge/host/receipts?transferId=\(encodedId)&revision=\(revision)") { result in
                if case .success(let response) = result, response.status == 200, let receipt = response.object {
                    connection.sendJSON(["kind": "receipt", "payload": receipt]) {}
                } else {
                    connection.sendJSON(["kind": "error", "code": "receipt_not_found"]) {}
                }
            }
        default:
            connection.sendJSON(["kind": "error", "code": "unsupported_action"]) {}
        }
    }

    private func randomCode() throws -> String {
        let bytes = try randomBytes(count: 4)
        let number = bytes.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) } % 1_000_000
        return String(format: "%06u", number)
    }

    private func expirePairingIfNeeded() {
        guard phase == "pairing", let pairingDeadline, Date() >= pairingDeadline else { return }
        stopListener()
        pairingCode = nil
        pairingId = nil
        self.pairingDeadline = nil
        pairingFailureCount = 0
        phase = "error"
        errorCode = "pairing_expired"
    }

    private func recordPairingFailure() {
        guard phase == "pairing" else { return }
        pairingFailureCount += 1
        guard pairingFailureCount >= 5 else { return }
        stopListener()
        pairingCode = nil
        pairingId = nil
        pairingDeadline = nil
        phase = "error"
        errorCode = "pairing_too_many_attempts"
    }

    private func randomBytes(count: Int) throws -> Data {
        var data = Data(count: count)
        let status = data.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, count, buffer.baseAddress!)
        }
        guard status == errSecSuccess else { throw BridgeHostError.random }
        return data
    }
}
