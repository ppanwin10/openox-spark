export function voiceExample(language: string) {
  switch (language) {
    case "zh": return "你好，我给你朗读时就是这个声音。";
    case "ja": return "こんにちは、読み上げるときはこの声です。";
    case "ko": return "안녕하세요, 읽어 드릴 때 이런 목소리예요.";
    default: return "Hi, this is how I sound when I read to you.";
  }
}

export function needsSpeechReview(text: string) {
  const phrase = text.normalize("NFKC").trim();
  return !phrase || phrase.length > 4000 || phrase.startsWith("/") || /[\r\n\u0000-\u001f]/u.test(phrase)
    || /^(?:yes|no|ok(?:ay)?|sure|go ahead|do it|continue|confirm|accept|deny|allow|approve|agree|unlock|hand back)\b|^(?:是|好|行|确认|继续|允许|批准|同意|拒绝|解锁|交还|接管)/iu.test(phrase)
    || /password|passcode|passkey|verification code|security code|card number|\botp\b|\bcvv\b|密码|验证码|安全码|银行卡|通行密钥/iu.test(phrase);
}

export function speakable(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]*?\S)\1/g, "$2")
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, 8_000);
}

const wide = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;
const weight = (text: string) => text.length + (text.match(wide)?.length ?? 0);

export function speechChunks(text: string) {
  const sentences = text.match(/[^。！？!?.\n]+[。！？!?.]*\n?|\n/g) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    const limit = [120, 180, 360][chunks.length] ?? 480;
    if (current && weight(current) >= 40 && weight(current + sentence) > limit) { chunks.push(current.trim()); current = ""; }
    current += sentence.length > 1_900 ? sentence.slice(0, 1_900) : sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}
