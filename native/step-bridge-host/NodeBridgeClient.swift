import Foundation

final class NodeBridgeClient {
    struct Response {
        let status: Int
        let object: [String: Any]?
    }

    private let baseURL: URL
    private let token: String
    private let session: URLSession

    init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 5
        configuration.timeoutIntervalForResource = 8
        self.session = URLSession(configuration: configuration)
    }

    func request(
        path: String,
        method: String = "GET",
        body: [String: Any]? = nil,
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        guard let url = URL(string: path, relativeTo: baseURL) else {
            completion(.failure(BridgeHostError.configuration))
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(token, forHTTPHeaderField: "x-student-track-step-bridge-token")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let body {
            guard JSONSerialization.isValidJSONObject(body),
                  let data = try? JSONSerialization.data(withJSONObject: body) else {
                completion(.failure(BridgeHostError.invalidMessage))
                return
            }
            request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        session.dataTask(with: request) { data, response, error in
            if error != nil {
                completion(.failure(BridgeHostError.nodeUnavailable))
                return
            }
            guard let http = response as? HTTPURLResponse else {
                completion(.failure(BridgeHostError.nodeUnavailable))
                return
            }
            let object: [String: Any]?
            if let data, !data.isEmpty,
               let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                object = value
            } else {
                object = nil
            }
            completion(.success(Response(status: http.statusCode, object: object)))
        }.resume()
    }
}
