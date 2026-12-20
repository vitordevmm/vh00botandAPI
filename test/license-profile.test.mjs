import assert from 'node:assert/strict'
import { test } from 'node:test'
import { licenseProfile } from '../src/shared/licenseProfile.ts'

test('perfil da licença usa nome e avatar PNG HTTPS do Discord', () => {
  const profile = licenseProfile('1393442237391573082', { displayName: 'Cliente', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1393442237391573082/avatar.png?size=128' }, {})
  assert.deepEqual(profile, { discordName: 'Cliente', discordAvatarUrl: 'https://cdn.discordapp.com/avatars/1393442237391573082/avatar.png?size=128' })
})

test('perfil da licença não devolve avatar externo ou sem HTTPS', () => {
  const profile = licenseProfile('1393442237391573082', null, { displayName: 'Cliente salvo', avatarUrl: 'http://example.com/avatar.svg' })
  assert.equal(profile.discordName, 'Cliente salvo')
  assert.equal(profile.discordAvatarUrl, 'https://cdn.discordapp.com/embed/avatars/0.png')
})
