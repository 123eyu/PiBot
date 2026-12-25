# Voice input engine (sherpa-onnx and ONNX Runtime)

Pi Bot bundles the following unmodified files in `voice-engine/` to run voice input and
conversation mode on this computer: speech recognition, voice activity detection and speech
synthesis.

| Files | License | Source |
|---|---|---|
| `sherpa-onnx.node`, `libsherpa-onnx-c-api.{dylib,so}` / `sherpa-onnx-c-api.dll` from the npm package `sherpa-onnx-<platform>` 2.0.4 | Apache-2.0 | https://github.com/k2-fsa/sherpa-onnx, npm packages `sherpa-onnx-node` / `sherpa-onnx-<platform>` 2.0.4 |
| `libonnxruntime.{dylib,so}` / `onnxruntime.dll`, `onnxruntime_providers_shared.dll` from the same package | MIT | https://github.com/microsoft/onnxruntime (1.28.2 as bundled by sherpa-onnx 2.0.4) |

The full text of the Apache License 2.0 is in `Apache-2.0.txt` next to this file. sherpa-onnx
statically includes further components under their own permissive licenses (for example
kaldi-native-fbank, Apache-2.0); see the sherpa-onnx repository. ONNX Runtime's own third-party
notices are in `onnxruntime-ThirdPartyNotices.txt` next to this file.

Speech models are not part of Pi Bot. A model (recognition, live text, voice activity or speech) is
downloaded only when you choose it in Settings › Voice, and keeps its own license (shown
next to it there): Qwen3-ASR (Apache-2.0), X-ASR (Apache-2.0), Silero VAD (MIT), MeloTTS (MIT).

## MIT License (ONNX Runtime)

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
