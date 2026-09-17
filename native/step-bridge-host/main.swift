import Dispatch
import Foundation

@main
struct StudentTrackStepBridgeHostApp {
    static func main() {
        let environment = ProcessInfo.processInfo.environment
        guard let rawURL = environment["STUDENT_TRACK_BASE_URL"],
              let baseURL = URL(string: rawURL),
              let token = environment["STUDENT_TRACK_STEP_BRIDGE_TOKEN"],
              !token.isEmpty else {
            FileHandle.standardError.write(Data("STEP bridge host: configuration_missing\n".utf8))
            exit(2)
        }
        let host = BridgeHost(baseURL: baseURL, token: token)
        host.start()
        dispatchMain()
    }
}
