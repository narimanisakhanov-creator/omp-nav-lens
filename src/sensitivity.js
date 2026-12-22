// Search the literal spelling, never compile the user's regex. Stems also catch
// camelCase, acronyms and joined identifiers; compound terms allow punctuation.
const identity = /auth|(?:log|sign)[^a-z0-9]{0,12}(?:in|out)|credential|creds|secret|token|pass[^a-z0-9]{0,12}(?:word|wd|phrase)|bearer|jwt|cookie|session|mfa|oidc|saml|totp|(?:^|[^a-z])(?:otp|pwd|sso)/i;
const identitySuffix = /Otp|OTP|Pwd|PWD|Sso|SSO/;
const keys = /(?:api|private|signing|ssh|access|encryption|client)[^a-z0-9]{0,12}key|keychain|keystore|keypair|vault|certificate|(?:^|[\\/])keys?[.\\/]|\.ssh|\.pem\b|\.npmrc|\.netrc|id_rsa|database[-_.]?url/i;
const access = /perm|privilege|access|rights|role|admin|acl|rbac|abac|secur|safety|guard|sandbox|(?:white|black)[-_. ]?list|csrf|cors|policy|policies|allow|deny|denied|capabilit|entitlement|isowner|can[-_. ]?(?:read|write|edit|delete|view|manage|modify)/i;
const credentialUrl = /:\/\/[^\s/:@]+:[^\s/@]+@/;
const security = /sensitive[-_. ]?data|protect|vulnerab|exploit|xss|injection|unsafe|untrusted|hardening|encrypt|decrypt|tls|(?:^|[^a-z])(?:cve|csp)\b/i;
const settings = /config|settings?|preferences|cfg|env|feature|flag|toggle|rollout|launchdarkly|argv|experimental|--[a-z]|debug|dry[-_. ]?run|__dev__|(?:is|use)[-_. ]?(?:prod\b|dev\b|staging|production|development)|(?:runtime|kill)[^a-z0-9]{0,12}(?:switch|option|gate|mode)|enable|disable/i;
const protectedIntent = /авторизац|аутентиф|секрет|парол|токен|(?:^|[^а-яё])ключ|уч[её]тн|доступ|(?:^|[^а-яё])прав(?:а|о|у|ами|ил|[^а-яё]|$)|разрешен|привилег|рол(?:ь|е[йв]|и|ям)|безопас|политик|настро[йе]|конфиг|флаг|переключател|фич|окружен/i;

// Only fixed stems enter this regex. Bound gaps and avoid joining unrelated
// words around short names (e.g. open_view must not become an env lookup).
const gap = String.raw`[ ._\-\t\[\]?*+\\]{0,12}`;
const splitTerms = new RegExp([
  'auth', 'credential', 'secret', 'token', 'password', 'passwd', 'apikey', 'session',
  'config', 'setting', 'feature', 'flag', 'toggle', 'permission', 'access',
  'авторизац', 'аутентиф', 'секрет', 'парол', 'токен', 'конфиг', 'настрой', 'флаг',
].map(term => term.split('').join(gap)).join('|'), 'i');
const splitShort = new RegExp(`(?:^|[^a-z0-9])(?:e${gap}n${gap}v|c${gap}f${gap}g)(?![a-z0-9])`, 'i');

function protectedSpelling(value) {
  return identity.test(value) || identitySuffix.test(value) || keys.test(value) || access.test(value) || security.test(value) ||
    settings.test(value) || protectedIntent.test(value) || credentialUrl.test(value) || splitTerms.test(value) || splitShort.test(value);
}

export function sensitive(value) {
  if (protectedSpelling(value)) return true;
  if (!/[^\x00-\x7f]/.test(value)) return false;
  // Classification only: never normalize the query key, marker or byte count.
  const folded = value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  return folded !== value && protectedSpelling(folded);
}
