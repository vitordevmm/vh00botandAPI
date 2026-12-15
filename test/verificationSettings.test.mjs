import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultVerificationSettings, verificationSettingsSchema } from '../src/shared/verificationSettings.ts';

test('configuração antiga recebe cor padrão ao ser lida', () => {
    const { color: _color, ...oldSettings } = defaultVerificationSettings;
    assert.equal(verificationSettingsSchema.parse(oldSettings).color, '#8fcf78');
});

test('cor inválida é recusada antes de publicar', () => {
    assert.equal(verificationSettingsSchema.safeParse({ ...defaultVerificationSettings, color: 'red' }).success, false);
    assert.equal(verificationSettingsSchema.safeParse({ ...defaultVerificationSettings, color: '#121212' }).success, true);
});
