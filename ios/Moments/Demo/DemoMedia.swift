import Foundation
import ImageIO
import MomentsAPI

/// Where the demo's photos and videos "live": URLs on a host that can't
/// exist, answered from files in the app and from the demo's own staging
/// folder (what the visitor picked). Nothing is fetched from the network.
struct DemoMedia: Sendable {
    /// `.invalid` never resolves (RFC 2606), so a URL that escaped the demo
    /// could not reach a server.
    static let origin: URL = {
        guard let url = URL(string: "https://demo.moments.invalid") else { preconditionFailure("the demo origin is a valid URL") }
        return url
    }()

    /// The folder the bundled media sit in.
    let resources: URL
    /// The demo's staging folder: `<root>/<ITEM-UUID>/<file>`.
    let stagingRoot: URL

    /// The URL of a file shipped in the app.
    static func url(bundled fileName: String) -> String {
        origin.appending(path: "media").appending(path: fileName).absoluteString
    }

    /// The URL of a file the visitor picked, by its staging path.
    static func url(staged relativePath: String) -> String {
        origin.appending(path: "staged").appending(path: relativePath).absoluteString
    }

    /// The file behind one of the demo's URLs; nil for anything else.
    func file(for url: URL) -> URL? {
        guard url.scheme == Self.origin.scheme, url.host() == Self.origin.host() else { return nil }
        let parts = url.path(percentEncoded: false).split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        switch parts.first {
        case "media" where parts.count == 2:
            guard parts[1].wholeMatch(of: /demo-[a-z0-9-]+\.(jpg|mp4)/) != nil else { return nil }
            return resources.appending(path: parts[1])
        case "staged" where parts.count == 3:
            // Exactly an item's folder and a plain file name: nothing can
            // point outside the staging folder.
            guard let owner = UUID(uuidString: parts[1]), Self.isPlainFileName(parts[2]) else { return nil }
            return stagingRoot.appending(path: owner.uuidString, directoryHint: .isDirectory).appending(path: parts[2])
        default:
            return nil
        }
    }

    /// Letters, digits, dot, dash and underscore, not starting with a dot:
    /// what the importer names its files, and nothing a path could hide in.
    static func isPlainFileName(_ name: String) -> Bool {
        name.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9._-]{0,119}/) != nil
    }

    /// A fetcher that reads the demo's files instead of the network; videos
    /// play straight from their file.
    func fetcher(identity: ClientIdentity = .fromBundle()) throws -> MediaFetcher {
        try MediaFetcher(baseURL: Self.origin, identity: identity, load: { request, maxBytes in
            guard let url = request.url, let file = file(for: url),
                  let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
            else { return (Data(), Self.response(for: request.url, status: 404)) }
            // As a server would for a body past the caller's limit; the
            // importer keeps photos far below it.
            guard size <= maxBytes else { return (Data(), Self.response(for: url, status: 413)) }
            guard let data = try? Data(contentsOf: file, options: .mappedIfSafe) else {
                return (Data(), Self.response(for: url, status: 404))
            }
            return (data, Self.response(for: url, status: 200))
        }, localFiles: { url in
            guard let file = file(for: url), FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else { return nil }
            return file
        })
    }

    private static func response(for url: URL?, status: Int) -> URLResponse {
        HTTPURLResponse(url: url ?? origin, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil) ?? URLResponse()
    }

    /// The pixel size of an image file, upright; nil when it can't be read.
    static func pixelSize(of file: URL) -> (width: Int, height: Int)? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0
        else { return nil }
        // Orientations 5...8 are stored on their side.
        let orientation = properties[kCGImagePropertyOrientation] as? Int ?? 1
        return (5...8).contains(orientation) ? (height, width) : (width, height)
    }
}
