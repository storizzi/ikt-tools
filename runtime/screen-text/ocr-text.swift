// Text on a screenshot, read with Apple's Vision framework (on every Mac).
// For system UI a harness cannot query: the iOS share sheet and the
// "Open in …?" prompt run out of the app's process, so their labels never
// reach the app's accessibility tree. runtime/screen-text compiles this once
// per source (swiftc, into the temp folder) and runs it on a screenshot.
//
//   swift ocr-text.swift <image.png>
//
// Prints one JSON array: [{ "text", "x", "y", "w", "h" }] in image pixels,
// origin top-left.
import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count > 1, let image = NSImage(contentsOfFile: args[1]),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  FileHandle.standardError.write("usage: ocr-text.swift <image>\n".data(using: .utf8)!)
  exit(2)
}
let width = Double(cg.width), height = Double(cg.height)
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])
var out: [[String: Any]] = []
for obs in request.results ?? [] {
  guard let top = obs.topCandidates(1).first else { continue }
  let b = obs.boundingBox
  out.append([
    "text": top.string,
    "x": b.origin.x * width,
    "y": (1 - b.origin.y - b.size.height) * height,
    "w": b.size.width * width,
    "h": b.size.height * height,
  ])
}
let data = try JSONSerialization.data(withJSONObject: out)
print(String(data: data, encoding: .utf8)!)
