// Client-side pre-check for obvious secrets before posting. The API runs its own scan (422 secret-detected);
// this one only saves a round trip and keeps the secret from leaving the machine. It NEVER returns or logs the
// matched text, only the class names.

const PLACEHOLDER = /^(<[^>]*>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\{\{[^}]*\}\}|%[A-Za-z_]+%|\*{3,}|x{3,}|\u2026|\.{3})$/i;

const RULES = [
  { name: 'chave de projeto do Dev Factory (pk_...)', re: /\bpk_(?:live|test)_[A-Za-z0-9]{8,}/ },
  { name: 'chave de acesso de nuvem (AWS)', re: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/ },
  { name: 'chave secreta de nuvem', re: /\b(?:aws_secret_access_key|secret_access_key|AccountKey|SharedAccessKey|client_secret)\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{16,}/i },
  { name: 'token de provedor (GitHub)', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { name: 'token de provedor (GitLab)', re: /\bglpat-[A-Za-z0-9_-]{16,}/ },
  { name: 'token de provedor (Slack)', re: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'token de provedor (API de modelo ou pagamento)', re: /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{32,}|sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,})/ },
  { name: 'token de provedor (Google)', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'token de provedor (npm)', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: 'token Bearer', re: /\bauthorization\s*[:=]\s*["']?bearer\s+[A-Za-z0-9._~+/=-]{20,}/i },
  { name: 'chave privada', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/ },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{5,}/ },
];

// scheme://user:password@host and "...;Password=...;" connection strings, unless the password is a placeholder.
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:([^\s@/'"]+)@[^\s/'"]+/gi;
const CONNECTION_STRING_PASSWORD = /(?:^|[;\s])(?:password|pwd)\s*=\s*([^;\s'"]{3,})/gi;

function hasRealPassword(text, re) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (!PLACEHOLDER.test(m[1])) return true;
  }
  return false;
}

/** Names of the secret classes found in the texts (empty array = nothing found). Never returns the values. */
export function findSecretClasses(...texts) {
  const joined = texts.filter((t) => typeof t === 'string').join('\n');
  const found = [];
  for (const rule of RULES) {
    if (rule.re.test(joined)) found.push(rule.name);
  }
  if (hasRealPassword(joined, URL_CREDENTIALS) || hasRealPassword(joined, CONNECTION_STRING_PASSWORD)) {
    found.push('string de conexão com senha');
  }
  return found;
}

export function secretRefusalMessage(classes) {
  return (
    `Não publiquei: o texto parece conter segredo (${classes.join('; ')}). ` +
    'Nada foi enviado ao Logbook. Remova o valor e descreva o problema sem ele; ' +
    'se precisar indicar onde o segredo está, cite só o nome (variável, cofre, caminho) ou use um marcador como <senha>.'
  );
}
