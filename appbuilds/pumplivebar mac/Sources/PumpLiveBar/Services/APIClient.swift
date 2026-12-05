import Foundation

public enum APIFetchResult: Sendable {
    case success(WidgetSummary, etag: String?)
    case notModified
    case unauthorized
    case rateLimited(retryAfterSec: Int?)
    case offline(String)
}

public struct ConnectionTestResult: Sendable {
    public let ok: Bool
    public let message: String
}

public final class APIClient: Sendable {
    private let session: URLSession

    public init() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 15
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        self.session = URLSession(configuration: config)
    }

    public func fetchWidgetSummary(
        serverUrl: String,
        apiKey: String,
        tz: String,
        dayMode: DayModeOption,
        strategy: StrategyOption,
        etag: String?
    ) async -> APIFetchResult {
        guard let url = buildUrl(serverUrl: serverUrl, tz: tz, dayMode: dayMode, strategy: strategy) else {
            return .offline("Invalid server URL")
        }

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("gzip", forHTTPHeaderField: "Accept-Encoding")
        let trimmedKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedKey.isEmpty {
            req.setValue(trimmedKey, forHTTPHeaderField: "X-Widget-Key")
        }
        if let etag, !etag.isEmpty {
            req.setValue(etag, forHTTPHeaderField: "If-None-Match")
        }

        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                return .offline("Invalid HTTP response")
            }

            switch http.statusCode {
            case 200:
                let decoded = try JSONDecoder().decode(WidgetSummary.self, from: data)
                let newEtag = http.value(forHTTPHeaderField: "ETag")
                return .success(decoded, etag: newEtag)
            case 304:
                return .notModified
            case 401, 403:
                return .unauthorized
            case 429:
                let retry = http.value(forHTTPHeaderField: "Retry-After").flatMap(Int.init)
                return .rateLimited(retryAfterSec: retry)
            default:
                return .offline("HTTP \(http.statusCode)")
            }
        } catch let decodingErr as DecodingError {
            return .offline("Decode error: \(decodingErr.localizedDescription)")
        } catch {
            return .offline(error.localizedDescription)
        }
    }

    public func testConnection(serverUrl: String, apiKey: String) async -> ConnectionTestResult {
        let res = await fetchWidgetSummary(
            serverUrl: serverUrl,
            apiKey: apiKey,
            tz: TimezoneOption.dubai.ianaIdentifier,
            dayMode: .dayAware,
            strategy: .balanced,
            etag: nil
        )
        switch res {
        case .success(let summary, _):
            return ConnectionTestResult(ok: true, message: "Connected (Score \(summary.readiness.score)/100 · \(summary.feed.status))")
        case .notModified:
            return ConnectionTestResult(ok: true, message: "Connected (304 Not Modified)")
        case .unauthorized:
            return ConnectionTestResult(ok: false, message: "Unauthorized (401) — Check Widget API Key")
        case .rateLimited(let retry):
            return ConnectionTestResult(ok: false, message: "Rate limited (429)\(retry.map { " — retry in \($0)s" } ?? "")")
        case .offline(let reason):
            return ConnectionTestResult(ok: false, message: "Failed: \(reason)")
        }
    }

    private func buildUrl(serverUrl: String, tz: String, dayMode: DayModeOption, strategy: StrategyOption) -> URL? {
        var base = serverUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if base.isEmpty { return nil }
        if !base.hasPrefix("http://") && !base.hasPrefix("https://") {
            base = "https://\(base)"
        }
        while base.hasSuffix("/") {
            base.removeLast()
        }
        var comps = URLComponents(string: "\(base)/api/v1/widget-summary")
        comps?.queryItems = [
            URLQueryItem(name: "tz", value: tz),
            URLQueryItem(name: "dayMode", value: dayMode.rawValue),
            URLQueryItem(name: "strategy", value: strategy.rawValue)
        ]
        return comps?.url
    }
}
