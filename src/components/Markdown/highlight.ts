import { highlight, supportsLanguage } from "cli-highlight";

export function getHighlightedCode(code: string, lang?: string) {
    try {
        if (lang && supportsLanguage(lang)) {
            return highlight(code, { language: lang, ignoreIllegals: true });
        } else if (!lang) {
            return highlight(code, { ignoreIllegals: true });
        }
    } catch (e) {
        // ignore
    }
    return code;
}
