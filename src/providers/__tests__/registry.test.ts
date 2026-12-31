import { describe, it, expect } from 'vitest';
import { getProvider, listProviders, isProviderConfigured } from '../registry.js';

describe('providers/registry', () => {
    it('registers only ollama and openai by default (unwired anthropic and gemini)', () => {
        const names = listProviders().map(p => p.name);
        expect(names).toEqual(['ollama', 'openai']);
        expect(() => getProvider('anthropic')).toThrow(/Unknown provider: anthropic/);
        expect(() => getProvider('gemini')).toThrow(/Unknown provider: gemini/);
        expect(isProviderConfigured('anthropic', { apiKey: 'sk-ant-test' })).toBe(false);
        expect(isProviderConfigured('gemini', { apiKey: 'gem-test' })).toBe(false);
    });
});
