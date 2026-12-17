import Foundation
import AVFoundation
import Speech

struct Span: Codable {
    let start: Double
    let end: Double
    let text: String
}

@main struct LocalSpeech {
    static func main() async {
        guard #available(macOS 26, *), CommandLine.arguments.count == 3 else { exit(64) }
        guard SpeechTranscriber.isAvailable,
              await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == "zh_CN" })
        else {
            FileHandle.standardError.write(Data("请检查 Apple 语音识别支持并安装简体中文语音资源。\n".utf8))
            exit(69)
        }
        do {
            let transcriber = SpeechTranscriber(locale: Locale(identifier: "zh_CN"),
                transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[1]))
            let reader = Task {
                var spans = [Span]()
                for try await result in transcriber.results {
                    let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty {
                        spans.append(Span(start: result.range.start.seconds, end: result.range.end.seconds, text: text))
                    }
                }
                return spans
            }
            if let end = try await analyzer.analyzeSequence(from: file) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            let spans = try await reader.value
            guard !spans.isEmpty else { exit(65) }
            let dir = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
            try JSONEncoder().encode(spans).write(to: dir.appendingPathComponent("apple_transcript.json"), options: .atomic)
            let lines = spans.map { String(format: "[%.2f–%.2fs] %@", $0.start, $0.end, $0.text) }
            try lines.joined(separator: "\n").write(to: dir.appendingPathComponent("apple_transcript.txt"), atomically: true, encoding: .utf8)
        } catch {
            FileHandle.standardError.write(Data("Apple 本机转写失败，请检查音频格式和语音资源。\n".utf8))
            exit(70)
        }
    }
}
