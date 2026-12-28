import Dispatch
import Foundation
import Network
import Security

private func dispatchData(_ data: Data) -> dispatch_data_t {
    precondition(!data.isEmpty)
    return data.withUnsafeBytes { raw in
        DispatchData(bytes: UnsafeRawBufferPointer(start: raw.baseAddress!, count: raw.count)) as __DispatchData
    }
}

func bridgeTLSParameters(psk: Data, identity: Data) -> NWParameters {
    let tls = NWProtocolTLS.Options()
    let securityOptions = tls.securityProtocolOptions
    sec_protocol_options_add_pre_shared_key(
        securityOptions,
        dispatchData(psk),
        dispatchData(identity)
    )
    sec_protocol_options_set_min_tls_protocol_version(
        securityOptions,
        tls_protocol_version_t.TLSv12
    )
    // Network.framework supports this PSK API with TLS 1.2, not TLS 1.3.
    sec_protocol_options_set_max_tls_protocol_version(
        securityOptions,
        tls_protocol_version_t.TLSv12
    )
    let parameters = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
    parameters.includePeerToPeer = true
    return parameters
}

final class FramedConnection {
    private static let maximumPayloadBytes = 8 * 1024 * 1024
    private let connection: NWConnection
    private let lifecycleLock = NSLock()
    private var closeHandler: (() -> Void)?
    private var didClose = false

    init(_ connection: NWConnection) {
        self.connection = connection
    }

    func setCloseHandler(_ handler: @escaping () -> Void) {
        lifecycleLock.lock()
        closeHandler = handler
        lifecycleLock.unlock()
    }

    func start(on queue: DispatchQueue, ready: @escaping (Result<Void, Error>) -> Void) {
        connection.stateUpdateHandler = { state in
            switch state {
            case .ready:
                ready(.success(()))
            case .failed:
                ready(.failure(BridgeHostError.invalidMessage))
            default:
                break
            }
        }
        connection.start(queue: queue)
    }

    func receiveJSON(completion: @escaping (Result<[String: Any], Error>) -> Void) {
        receiveExactly(4) { [weak self] headerResult in
            guard let self else { return }
            switch headerResult {
            case .failure(let error):
                completion(.failure(error))
            case .success(let header):
                let count = header.reduce(0) { ($0 << 8) | Int($1) }
                guard count > 0, count <= Self.maximumPayloadBytes else {
                    completion(.failure(BridgeHostError.messageTooLarge))
                    return
                }
                self.receiveExactly(count) { bodyResult in
                    switch bodyResult {
                    case .failure(let error):
                        completion(.failure(error))
                    case .success(let body):
                        guard let object = try? JSONSerialization.jsonObject(with: body),
                              let dictionary = object as? [String: Any] else {
                            completion(.failure(BridgeHostError.invalidMessage))
                            return
                        }
                        completion(.success(dictionary))
                    }
                }
            }
        }
    }

    func sendJSON(_ object: [String: Any], completion: @escaping () -> Void) {
        guard JSONSerialization.isValidJSONObject(object),
              let body = try? JSONSerialization.data(withJSONObject: object),
              body.count <= Self.maximumPayloadBytes else {
            finish()
            completion()
            return
        }
        var length = UInt32(body.count).bigEndian
        var frame = Data(bytes: &length, count: MemoryLayout<UInt32>.size)
        frame.append(body)
        connection.send(content: frame, completion: .contentProcessed { [weak self] _ in
            self?.finish()
            completion()
        })
    }

    func cancel() {
        finish()
    }

    private func receiveExactly(_ count: Int, completion: @escaping (Result<Data, Error>) -> Void) {
        var accumulated = Data()
        func readNext() {
            connection.receive(
                minimumIncompleteLength: 1,
                maximumLength: count - accumulated.count
            ) { data, _, isComplete, error in
                if let data { accumulated.append(data) }
                if accumulated.count == count {
                    completion(.success(accumulated))
                } else if error != nil || isComplete {
                    completion(.failure(BridgeHostError.invalidMessage))
                } else {
                    readNext()
                }
            }
        }
        readNext()
    }

    private func finish() {
        let handler: (() -> Void)?
        lifecycleLock.lock()
        if didClose {
            lifecycleLock.unlock()
            return
        }
        didClose = true
        handler = closeHandler
        closeHandler = nil
        lifecycleLock.unlock()

        connection.cancel()
        handler?()
    }
}
