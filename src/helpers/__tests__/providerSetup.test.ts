import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    defaultBaseUrlFor,
    detectEnvForProvider,
    maskKey,
    WIZARD_PRESETS,
    DEFAULT_OLLAMA_BASE_URL,
    DEFAULT_OPENAI_BASE_URL,
    DEFAULT_OPENROUTER_BASE_URL,
    DEFAULT_GROQ_BASE_URL,
    DEFAULT_DEEPSEEK_BASE_URL,
} from '../providerSetup.js';

describe('providerSetup helpers', () => {
    describe('defaultBaseUrlFor', () => {
        it('returns correct base URLs for each provider preset', () => {
            expect(defaultBaseUrlFor('ollama')).toBe(DEFAULT_OLLAMA_BASE_URL);
            expect(defaultBaseUrlFor('openrouter')).toBe(DEFAULT_OPENROUTER_BASE_URL);
            expect(defaultBaseUrlFor('groq')).toBe(DEFAULT_GROQ_BASE_URL);
            expect(defaultBaseUrlFor('deepseek')).toBe(DEFAULT_DEEPSEEK_BASE_URL);
            expect(defaultBaseUrlFor('openai')).toBe(DEFAULT_OPENAI_BASE_URL);
            expect(defaultBaseUrlFor('custom-unknown')).toBe(DEFAULT_OPENAI_BASE_URL);
        });
    });

    describe('maskKey', () => {
        it('masks short keys completely', () => {
            expect(maskKey('')).toBe('');
            expect(maskKey('1234')).toBe('••••••••');
            expect(maskKey('12345678')).toBe('••••••••');
        });

        it('masks middle portion of standard API keys', () => {
            const key = 'sk-ant-api03-1234567890abcdef-XYZ';
            const masked = maskKey(key);
            expect(masked.startsWith('sk-a')).toBe(true);
            expect(masked.endsWith('-XYZ')).toBe(true);
            expect(masked).toContain('••••••••');
            expect(masked).not.toContain('1234567890abcdef');
        });
    });

    describe('detectEnvForProvider', () => {
        const originalEnv = process.env;

        beforeEach(() => {
            process.env = { ...originalEnv };
        });

        afterEach(() => {
            process.env = originalEnv;
        });

        it('detects OpenAI API key and custom base URL', () => {
            process.env.OPENAI_API_KEY = 'sk-test-openai';
            process.env.OPENAI_BASE_URL = 'https://custom.openai.endpoint/v1';
            const detected = detectEnvForProvider('openai');
            expect(detected).toEqual({
                envKeyName: 'OPENAI_API_KEY',
                envKeyValue: 'sk-test-openai',
                baseUrl: 'https://custom.openai.endpoint/v1',
            });
        });

        it('detects Groq API key from GROQ_API_KEY', () => {
            process.env.GROQ_API_KEY = 'gsk_test_key';
            const detected = detectEnvForProvider('groq');
            expect(detected).toEqual({
                envKeyName: 'GROQ_API_KEY',
                envKeyValue: 'gsk_test_key',
            });
        });

        it('does not treat GOOGLE_API_KEY as wired Gemini provider credentials', () => {
            process.env.GOOGLE_API_KEY = 'AIzaSyGoogleKey';
            expect(detectEnvForProvider('gemini')).toBeNull();
        });

        it('detects Ollama host from OLLAMA_HOST', () => {
            process.env.OLLAMA_HOST = 'http://192.168.1.100:11434';
            const detected = detectEnvForProvider('ollama');
            expect(detected).toEqual({
                envKeyName: 'OLLAMA_HOST',
                envKeyValue: 'http://192.168.1.100:11434',
                baseUrl: 'http://192.168.1.100:11434',
            });
        });

        it('returns null when no matching environment variable exists', () => {
            delete process.env.OPENAI_API_KEY;
            expect(detectEnvForProvider('openai')).toBeNull();
        });
    });

    describe('WIZARD_PRESETS', () => {
        it('includes standard presets without wired anthropic or gemini entries', () => {
            const names = WIZARD_PRESETS.map(p => p.name);
            expect(names).not.toContain('anthropic');
            expect(names).not.toContain('gemini');
            expect(names).toContain('openai');
            expect(names).toContain('ollama');
            expect(names).toContain('openrouter');
            expect(names).toContain('groq');
            expect(names).toContain('deepseek');
            expect(names).toContain('custom');
        });
    });
});
