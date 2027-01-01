import ImageIO
import UIKit
import UniformTypeIdentifiers

/// One picture as it will be sent.
struct SharedImage: Codable, Identifiable {
    let id: String
    let fileName: String
    let mimeType: String
    let data: Data

    var wire: [String: Any] {
        [
            "id": id, "fileName": fileName, "mimeType": mimeType, "size": data.count,
            "base64": data.base64EncodedString(),
        ]
    }
}

/// What another app handed over.
struct SharedContent: Codable {
    static let imageLimit = 5

    var text: String?
    var url: String?
    var images: [SharedImage] = []

    var isEmpty: Bool { (text ?? "").isEmpty && url == nil && images.isEmpty }

    struct Unreadable: Error {}

    /// Everything the items hold, or an error: part of a share is never sent as
    /// if it were all of it.
    static func read(_ items: [NSExtensionItem]) async throws -> SharedContent {
        var content = SharedContent()
        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    content.images.append(
                        try await image(from: provider, number: content.images.count + 1))
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    let value = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier)
                    guard let url = value as? URL ?? (value as? Data).flatMap({ URL(dataRepresentation: $0, relativeTo: nil) }),
                          !url.isFileURL
                    else { throw Unreadable() }
                    content.url = url.absoluteString
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    let value = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
                    guard let text = value as? String ?? (value as? Data).flatMap({ String(data: $0, encoding: .utf8) })
                    else { throw Unreadable() }
                    content.text = [content.text, text].compactMap { $0 }.joined(separator: "\n\n")
                } else {
                    throw Unreadable()
                }
            }
            content.add(caption: item.attributedContentText?.string ?? "")
        }
        guard !content.isEmpty, content.images.count <= imageLimit else { throw Unreadable() }
        return content
    }

    /// The text beside the attachments, which some apps repeat as one of them.
    private mutating func add(caption: String) {
        let caption = caption.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !caption.isEmpty, caption != url, text?.contains(caption) != true else { return }
        if let shared = text, !caption.contains(shared) {
            text = caption + "\n\n" + shared
        } else {
            text = caption
        }
    }

    private static func image(from provider: NSItemProvider, number: Int) async throws -> SharedImage {
        let name = provider.suggestedName
        if let image = try? await imageFile(from: provider, name: name, number: number) { return image }
        // Some apps hand over a picture in memory and no file.
        let value = try await provider.loadItem(forTypeIdentifier: UTType.image.identifier)
        guard let data = (value as? UIImage)?.pngData() else { throw Unreadable() }
        return try prepared(CGImageSourceCreateWithData(data as CFData, nil), name: name, number: number)
    }

    /// The file is only there until the closure returns.
    private static func imageFile(
        from provider: NSItemProvider, name: String?, number: Int
    ) async throws -> SharedImage {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, error in
                continuation.resume(
                    with: Result {
                        guard let url else { throw error ?? Unreadable() }
                        return try prepared(
                            CGImageSourceCreateWithURL(url as CFURL, nil), name: name, number: number)
                    })
            }
        }
    }

    /// The composer's own limits (`composer-image-preparation-session.ts`), met
    /// by decoding at the size that is kept: an extension has little memory.
    private static let maxBytes = 3_932_160

    private static func prepared(_ source: CGImageSource?, name: String?, number: Int) throws -> SharedImage {
        guard let source else { throw Unreadable() }
        for side in [2576, 1932, 1416] {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: side,
                kCGImageSourceShouldCacheImmediately: true,
            ]
            guard let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
                throw Unreadable()
            }
            let image = UIImage(cgImage: picture)
            let isPNG = (CGImageSourceGetType(source) as String?) == UTType.png.identifier
            let attempts: [(Data?, String, String)] =
                (isPNG ? [(image.pngData(), "image/png", "png")] : [])
                + [0.92, 0.78].map { (image.jpegData(compressionQuality: $0), "image/jpeg", "jpg") }
            for case let (data?, mimeType, ending) in attempts where data.count <= maxBytes {
                let base = name.map { ($0 as NSString).deletingPathExtension } ?? "Image \(number)"
                return SharedImage(
                    id: UUID().uuidString.lowercased(), fileName: "\(base).\(ending)", mimeType: mimeType, data: data)
            }
        }
        throw Unreadable()
    }
}
