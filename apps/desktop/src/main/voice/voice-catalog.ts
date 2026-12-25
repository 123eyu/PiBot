import type { VoiceModelId, VoiceModelView } from "../../shared/voice.ts";

export interface VoiceModelFile {
  /** Relative path inside the model folder; also the path under each source's base URL. */
  name: string;
  bytes: number;
  sha256: string;
}

export type VoiceSourceId = "huggingface" | "modelscope";

export interface VoiceModelSource {
  id: VoiceSourceId;
  /** `${base}/${file.name}`; pinned to one commit so a moved branch cannot change the bytes. */
  base: string;
}

export interface VoiceCatalogModel extends Omit<VoiceModelView, "download" | "bytes"> {
  id: VoiceModelId;
  files: readonly VoiceModelFile[];
  /** Tried fastest first. Every file is checked against its size and SHA-256, so a copy on a
   * community mirror is as safe as the original. */
  sources: readonly VoiceModelSource[];
}

const QWEN3_ASR_FILES: readonly VoiceModelFile[] = [
  {
    name: "conv_frontend.onnx",
    bytes: 44_148_281,
    sha256: "d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e",
  },
  {
    name: "encoder.int8.onnx",
    bytes: 182_491_662,
    sha256: "60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9",
  },
  {
    name: "decoder.int8.onnx",
    bytes: 755_914_231,
    sha256: "4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771",
  },
  {
    name: "tokenizer/merges.txt",
    bytes: 1_671_853,
    sha256: "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
  },
  {
    name: "tokenizer/tokenizer_config.json",
    bytes: 12_487,
    sha256: "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c",
  },
  {
    name: "tokenizer/vocab.json",
    bytes: 2_776_833,
    sha256: "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910",
  },
];

/**
 * Recognition: only Qwen3-ASR for now; the list form keeps room for more. The files
 * are sherpa-onnx's int8 export of Qwen/Qwen3-ASR-0.6B (Apache-2.0). ModelScope has no copy from
 * the exporter, so two community copies are listed; both were byte-identical when pinned.
 */
export const VOICE_MODELS: readonly VoiceCatalogModel[] = [
  {
    id: "qwen3-asr-0.6b",
    role: "asr",
    name: "Qwen3-ASR 0.6B",
    author: "Alibaba Qwen",
    licenseUrl: "https://huggingface.co/Qwen/Qwen3-ASR-0.6B",
    languages: [
      "zh",
      "en",
      "yue",
      "ja",
      "ko",
      "de",
      "fr",
      "es",
      "pt",
      "it",
      "ru",
      "ar",
      "id",
      "th",
      "vi",
      "tr",
      "hi",
      "ms",
      "nl",
      "sv",
      "da",
      "fi",
      "pl",
      "cs",
      "fil",
      "fa",
      "el",
      "hu",
      "mk",
      "ro",
    ],
    highlights: ["recommended", "accurate"],
    files: QWEN3_ASR_FILES,
    sources: [
      {
        id: "huggingface",
        base: "https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a",
      },
      {
        id: "modelscope",
        base: "https://www.modelscope.cn/models/jkman2023/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/fb4dfc8713d81f913e21042e4d66e5b5cc27dc8a",
      },
      {
        id: "modelscope",
        base: "https://www.modelscope.cn/models/fjqz177/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/c3d026249b8e328b1bb7bc6f300aee0d4d0657b4",
      },
    ],
  },
  // Live text while the person speaks (Apache-2.0): the 480 ms streaming export. The 160 ms one
  // answers ~0.3 s sooner but no Hugging Face copy of its files exists. All copies listed were
  // byte-identical to sherpa-onnx's own release when pinned.
  {
    id: "x-asr-zh-en",
    role: "live",
    name: "X-ASR zh-en",
    author: "Gilgamesh-J",
    licenseUrl: "https://huggingface.co/GilgameshWind/X-ASR-zh-en",
    languages: ["zh", "en"],
    highlights: [],
    files: [
      {
        name: "encoder.int8.onnx",
        bytes: 155_278_641,
        sha256: "908596dcc137a73b95be908ca55e88caa1b3dbbe8027c171615f4b0609c5eb1e",
      },
      {
        name: "decoder.onnx",
        bytes: 11_309_084,
        sha256: "a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257",
      },
      {
        name: "joiner.int8.onnx",
        bytes: 2_581_422,
        sha256: "aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3",
      },
      {
        name: "tokens.txt",
        bytes: 58_806,
        sha256: "b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c",
      },
    ],
    sources: [
      {
        id: "huggingface",
        base: "https://huggingface.co/lorneluo/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05/resolve/4b86b17a5b96dcf6026a73e2239271faa9d6f5df",
      },
      {
        id: "modelscope",
        base: "https://www.modelscope.cn/models/bujidc/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05/resolve/57f0a27e56d43b36f350be2ecc4a2200232d13e7",
      },
      {
        id: "modelscope",
        base: "https://www.modelscope.cn/models/lorneluo/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05/resolve/6f3bc7406a50a0285c42e70074f410ef023a5ac7",
      },
    ],
  },
  // Conversation mode. Silero VAD finds where speech starts and ends in the live microphone
  // stream (MIT, the v4 export sherpa-onnx documents; ~1.8 MB). The ModelScope copy is the same
  // file under v4/, so that source's base carries the folder.
  {
    id: "silero-vad",
    role: "vad",
    name: "Silero VAD",
    author: "Silero",
    licenseUrl: "https://github.com/snakers4/silero-vad/blob/master/LICENSE",
    languages: [],
    highlights: [],
    files: [
      {
        name: "silero_vad.onnx",
        bytes: 1_807_522,
        sha256: "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28",
      },
    ],
    sources: [
      {
        id: "huggingface",
        base: "https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc",
      },
      {
        id: "modelscope",
        base: "https://www.modelscope.cn/models/pengzhendong/silero-vad/resolve/370539c71ec0ac703627938064cf31c1852186d7/v4",
      },
    ],
  },
  // Spoken replies: sherpa-onnx's export of MeloTTS Chinese+English (MIT, one voice). The float
  // model, not the int8 one: on Apple Silicon the int8 export ran slower than real time (RTF
  // ~1.2) while the float one runs at ~0.25 on four threads, so the first words play in ~150 ms.
  // jieba's dictionary folder is no longer read by the engine and is not downloaded.
  {
    id: "melo-tts-zh-en",
    role: "tts",
    name: "MeloTTS 中文 + English",
    author: "MyShell.ai",
    licenseUrl: "https://github.com/myshell-ai/MeloTTS/blob/main/LICENSE",
    languages: ["zh", "en"],
    highlights: [],
    files: [
      {
        name: "model.onnx",
        bytes: 170_429_550,
        sha256: "bf30582eb1b012250a35b1a4a80e7dfbcf8485e7bb9de0d95efbbeef0e4ad86d",
      },
      {
        name: "lexicon.txt",
        bytes: 6_837_671,
        sha256: "7236884b02435ac5d10cf69b4be40a61b45aa676b5300f0e412f185748fee528",
      },
      {
        name: "tokens.txt",
        bytes: 655,
        sha256: "d18664a7e12bd7ea1022ddaf951e534e136815016c5a809d6b64156bffb4369d",
      },
      {
        name: "date.fst",
        bytes: 59_154,
        sha256: "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718",
      },
      {
        name: "number.fst",
        bytes: 64_482,
        sha256: "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd",
      },
      {
        name: "phone.fst",
        bytes: 88_630,
        sha256: "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7",
      },
      {
        name: "new_heteronym.fst",
        bytes: 21_974,
        sha256: "ca14b2127e27baa571664e4bb791e143e7425f56a6bc29db08d74f97e6aa4e29",
      },
    ],
    sources: [
      {
        id: "huggingface",
        base: "https://huggingface.co/csukuangfj/vits-melo-tts-zh_en/resolve/a0d5c6a264c0ef92d70d8661d8cc502d79627cd6",
      },
      {
        id: "modelscope",
        base: "https://www.modelscope.cn/models/openapps/vits-melo-tts-zh_en/resolve/e7537c4e94c61d75b98c0df5d76e188a15e23822",
      },
      {
        id: "modelscope",
        base: "https://www.modelscope.cn/models/liaowenbin/vits-melo-tts-zh_en/resolve/6fa9bcfa2dcea1d36921ab1c74b7a23a3ce4a4d3",
      },
    ],
  },
];

export function voiceModel(id: VoiceModelId) {
  return VOICE_MODELS.find((model) => model.id === id);
}

export const modelBytes = (model: VoiceCatalogModel) =>
  model.files.reduce((sum, file) => sum + file.bytes, 0);

/** The small file of each model used to measure which source answers fastest from this network. */
export const probeFile = (model: VoiceCatalogModel) =>
  model.files.reduce((small, file) => (file.bytes < small.bytes ? file : small)).name;

/** Redirect targets each source may hand a download to (their CDNs). */
export function sourceHostAllowed(host: string) {
  return (
    host === "huggingface.co" ||
    host.endsWith(".hf.co") ||
    host.endsWith(".huggingface.co") ||
    host === "www.modelscope.cn" ||
    host === "modelscope.cn" ||
    host.endsWith(".modelscope.cn")
  );
}
