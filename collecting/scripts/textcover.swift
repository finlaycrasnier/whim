// Measures each image and the text on it with macOS Vision. photos.py compiles and runs it.
//
//   swiftc -O collecting/scripts/textcover.swift -o <bin>/textcover
//   <bin>/textcover < paths.txt
//
// It reads one image path per line on standard input and prints one JSON line per image:
//   {"path": ..., "width": n, "height": n, "cover": f, "chars": n, "lines": n}
// or {"path": ..., "error": "..."} when the image cannot be read.
// width and height are the pixel size as the image displays (EXIF rotation applied).
// cover is the share of the image area inside text boxes (summed, capped at 1).
// chars and lines count the recognised text with a confidence of at least 0.5.
// Everything runs on this Mac. Nothing leaves it.
import Foundation
import ImageIO
import Vision

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func measure(_ path: String) {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        emit(["path": path, "error": "unreadable"])
        return
    }
    var width = image.width, height = image.height
    var orientation = CGImagePropertyOrientation.up
    if let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
       let raw = props[kCGImagePropertyOrientation] as? UInt32,
       let o = CGImagePropertyOrientation(rawValue: raw) {
        orientation = o
        if [.left, .leftMirrored, .right, .rightMirrored].contains(o) { swap(&width, &height) }
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    let handler = VNImageRequestHandler(cgImage: image, orientation: orientation, options: [:])
    var cover = 0.0, chars = 0, lines = 0
    do {
        try handler.perform([request])
        for obs in request.results ?? [] {
            guard let top = obs.topCandidates(1).first, top.confidence >= 0.5 else { continue }
            let text = top.string.trimmingCharacters(in: .whitespaces)
            if text.isEmpty { continue }
            cover += Double(obs.boundingBox.width * obs.boundingBox.height)
            chars += text.count
            lines += 1
        }
    } catch {
        emit(["path": path, "width": width, "height": height, "error": "vision: \(error.localizedDescription)"])
        return
    }
    emit(["path": path, "width": width, "height": height, "cover": min(cover, 1.0), "chars": chars, "lines": lines])
}

while let line = readLine() {
    let path = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if !path.isEmpty { autoreleasepool { measure(path) } }
}
