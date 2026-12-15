import assert from 'node:assert/strict';
import test from 'node:test';
import { decideVerificationStatus } from '../src/shared/verificationDecision.ts';

const base = { previousStatus: undefined, directBan: false, blockedIp: false, knownOtherAccounts: false, approvedSharedIp: false };

test('uma conta nova sem sinais pode ser verificada', () => {
    assert.equal(decideVerificationStatus(base), 'verified');
});

test('IP compartilhado leva uma nova conta à revisão, sem ban automático', () => {
    assert.equal(decideVerificationStatus({ ...base, knownOtherAccounts: true }), 'review');
});

test('uma conta aprovada pode compartilhar IP com outra pessoa', () => {
    assert.equal(decideVerificationStatus({ ...base, previousStatus: 'verified', knownOtherAccounts: true, approvedSharedIp: true }), 'verified');
});

test('ban de IP exige revisão de outra conta no mesmo IP', () => {
    assert.equal(decideVerificationStatus({ ...base, blockedIp: true }), 'review');
});

test('ban direto da conta prevalece sobre exceção de IP', () => {
    assert.equal(decideVerificationStatus({ ...base, directBan: true, approvedSharedIp: true }), 'banned');
});

test('conta em revisão permanece assim até decisão do administrador', () => {
    assert.equal(decideVerificationStatus({ ...base, previousStatus: 'review' }), 'review');
});
