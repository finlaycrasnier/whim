// Finds what a card's crop must not cut: the faces and the lines of text in each photo of a folder, and the part that
// draws the eye. It uses the Mac's own Vision library, so it is free and nothing leaves the machine.
//
// Run from the worker folder, after photos are added to the cache:
//   swiftc -O scripts/photo-focus.swift -o /tmp/photo-focus && /tmp/photo-focus ../collecting/cache/photos ../planning/data/photo-focus.json
// The output maps a file name to { faces, text, eye }, each a list of [left, top, right, bottom] in parts of the image's
// width and height. Files already in the output are skipped, so a stopped run
// carries on where it was. scripts/cards/crop.mjs reads it.
import Foundation
import ImageIO
import Vision

let args = CommandLine.arguments
guard args.count == 3 else { print("usage: photo-focus <photo folder> <output file>"); exit(1) }
let folder = URL(fileURLWithPath: args[1]), output = URL(fileURLWithPath: args[2])
typealias Boxes = [String: [[Double]]]
var found: [String: Boxes] = (try? JSONDecoder().decode([String: Boxes].self, from: Data(contentsOf: output))) ?? [:]
let types: Set = ["jpg", "jpeg", "png", "webp", "gif", "avif"]
let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
  .filter { types.contains($0.pathExtension.lowercased()) && found[$0.lastPathComponent] == nil }
let lock = NSLock()
let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]
func save() { try? encoder.encode(found).write(to: output) }

func box(_ r: CGRect) -> [Double] {
  [r.minX, 1 - r.maxY, r.maxX, 1 - r.minY].map { (Double($0) * 1000).rounded() / 1000 }
}

DispatchQueue.concurrentPerform(iterations: files.count) { i in
  autoreleasepool {
    let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1000] as CFDictionary
    guard let source = CGImageSourceCreateWithURL(files[i] as CFURL, nil), let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return }
    let faces = VNDetectFaceRectanglesRequest(), text = VNRecognizeTextRequest(), eye = VNGenerateAttentionBasedSaliencyImageRequest()
    text.recognitionLevel = .accurate
    guard (try? VNImageRequestHandler(cgImage: image).perform([faces, text, eye])) != nil else { return }
    let entry: Boxes = [
      "faces": (faces.results ?? []).filter { $0.confidence > 0.6 }.map { box($0.boundingBox) },
      "text": (text.results ?? []).filter { $0.confidence > 0.3 && ($0.topCandidates(1).first?.string.count ?? 0) >= 3 }.map { box($0.boundingBox) },
      "eye": (eye.results?.first?.salientObjects ?? []).map { box($0.boundingBox) },
    ]
    lock.lock(); found[files[i].lastPathComponent] = entry; if found.count % 200 == 0 { save() }; lock.unlock()
  }
}
save()
print("\(files.count) photos read, \(found.count) in \(output.lastPathComponent)")
