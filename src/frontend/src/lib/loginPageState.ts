/**
 * Router state another page passes to /login. `password-changed`: the profile page changed
 * the password and the server revoked every session (updateCredentials 204).
 */
export type LoginPageState = { authNotice: 'password-changed' }
