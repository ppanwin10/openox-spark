// UTF-8 here, flat and fast (text.ts); other encodings with the general decoder.
import { TextDecoder as General } from "text-encoding";
import { TextDecoder, TextEncoder, setFallbackDecoder } from "../text";
setFallbackDecoder(General as never);
Object.assign(globalThis, { TextEncoder, TextDecoder });
