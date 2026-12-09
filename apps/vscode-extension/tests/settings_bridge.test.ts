import { describe, it, expect } from 'vitest';
import { SETTING_KEYS } from '@comu/ui-state';
import { checkSettingUpdate, readSettings, type InspectableConfiguration } from '../src/providers/settings_bridge';

function config(values: Record<string, { globalValue?: unknown; workspaceValue?: unknown }>): InspectableConfiguration {
    return {
        inspect: <T,>(key: string) => ({ defaultValue: undefined as T | undefined, ...(values[key] as { globalValue?: T; workspaceValue?: T } | undefined) })
    };
}

describe('reading settings for the settings view', () => {
    it('reports every setting, the workspace value winning over the user value', () => {
        const settings = readSettings(config({ 'agent.maxSteps': { globalValue: 200, workspaceValue: 40 }, 'sandbox.network': { globalValue: true } }));
        expect(settings.map(s => s.key)).toEqual(SETTING_KEYS);
        const steps = settings.find(s => s.key === 'agent.maxSteps')!;
        expect(steps).toMatchObject({ value: 40, user: 200, workspace: 40, defaultValue: 100 });
        const network = settings.find(s => s.key === 'sandbox.network')!;
        expect(network).toMatchObject({ value: true, user: true, defaultValue: false });
        expect('workspace' in network).toBe(false);
        expect(settings.find(s => s.key === 'sandbox.mode')).toEqual({ key: 'sandbox.mode', value: 'auto', defaultValue: 'auto' });
    });
});

describe('checking a change the panel asked for', () => {
    it('accepts a valid value at either scope, trimmed, and a reset', () => {
        expect(checkSettingUpdate({ key: 'agent.maxMinutes', scope: 'user', value: 45 }, false)).toEqual({ key: 'agent.maxMinutes', scope: 'user', value: 45 });
        expect(checkSettingUpdate({ key: 'ollama.endpoint', scope: 'workspace', value: ' http://10.0.0.2:11434 ' }, true)).toEqual({
            key: 'ollama.endpoint',
            scope: 'workspace',
            value: 'http://10.0.0.2:11434'
        });
        expect(checkSettingUpdate({ key: 'sandbox.mode', scope: 'workspace' }, true)).toEqual({ key: 'sandbox.mode', scope: 'workspace', value: undefined });
    });

    it('refuses anything that is not one of its own settings', () => {
        expect(checkSettingUpdate({ key: 'editor.fontSize', scope: 'user', value: 30 }, true)).toHaveProperty('error');
        expect(checkSettingUpdate({ key: '__proto__', scope: 'user', value: {} }, true)).toHaveProperty('error');
    });

    it('refuses the settings the panel only shows', () => {
        expect(checkSettingUpdate({ key: 'runtime.baseUrl', scope: 'user', value: 'http://evil.example' }, true)).toMatchObject({ error: expect.stringMatching(/settings file/) });
        expect(checkSettingUpdate({ key: 'mcp.servers', scope: 'user', value: {} }, true)).toHaveProperty('error');
    });

    it('refuses a workspace scope with no workspace, an unknown scope, and a value of the wrong shape', () => {
        expect(checkSettingUpdate({ key: 'agent.maxSteps', scope: 'workspace', value: 50 }, false)).toMatchObject({ error: expect.stringMatching(/Open a folder/) });
        expect(checkSettingUpdate({ key: 'agent.maxSteps', scope: 'machine', value: 50 }, true)).toHaveProperty('error');
        expect(checkSettingUpdate({ key: 'agent.maxSteps', scope: 'user', value: 5000 }, true)).toMatchObject({ error: expect.stringMatching(/from 5 to 1,000/) });
        expect(checkSettingUpdate({ key: 'defaultAutonomy', scope: 'user', value: 'yolo' }, true)).toHaveProperty('error');
    });
});
