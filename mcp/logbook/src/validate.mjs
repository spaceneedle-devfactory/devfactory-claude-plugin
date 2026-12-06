// Minimal validator for the subset of JSON Schema 2020-12 the tool input schemas use
// (type, properties, required, additionalProperties:false, enum, minLength/maxLength, pattern,
// minimum/maximum, array items/minItems/maxItems/uniqueItems). Errors are short Portuguese messages the
// agent can act on (MCP: input validation problems are tool execution errors with isError true).

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function isType(v, t) {
  if (t === 'integer') return Number.isInteger(v);
  if (t === 'number') return typeof v === 'number' && Number.isFinite(v);
  return typeOf(v) === t;
}

const TYPE_PT = { string: 'texto', integer: 'número inteiro', number: 'número', boolean: 'verdadeiro/falso', array: 'lista', object: 'objeto' };

function check(schema, value, where, errors) {
  if (schema.type && !isType(value, schema.type)) {
    errors.push(`${where}: esperado ${TYPE_PT[schema.type] || schema.type}.`);
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${where}: use um destes valores: ${schema.enum.join(', ')}.`);
    return;
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) errors.push(`${where}: mínimo de ${schema.minLength} caracteres.`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${where}: máximo de ${schema.maxLength} caracteres (veio com ${value.length}).`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${where}: formato inválido.`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${where}: mínimo ${schema.minimum}.`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${where}: máximo ${schema.maximum}.`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${where}: informe pelo menos ${schema.minItems} item(ns).`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${where}: no máximo ${schema.maxItems} itens.`);
    if (schema.items) value.forEach((item, i) => check(schema.items, item, `${where}[${i}]`, errors));
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    for (const key of schema.required || []) {
      if (value[key] === undefined || value[key] === null) errors.push(`${where === 'argumentos' ? key : `${where}.${key}`}: obrigatório.`);
    }
    for (const [key, v] of Object.entries(value)) {
      const sub = schema.properties[key];
      if (!sub) {
        if (schema.additionalProperties === false) errors.push(`${where === 'argumentos' ? key : `${where}.${key}`}: parâmetro desconhecido.`);
        continue;
      }
      if (v === undefined || v === null) continue;
      check(sub, v, where === 'argumentos' ? key : `${where}.${key}`, errors);
    }
  }
}

/** @returns {{ok: true} | {ok: false, message: string}} */
export function validateArgs(schema, args) {
  const value = args === undefined || args === null ? {} : args;
  if (typeOf(value) !== 'object') return { ok: false, message: 'Os argumentos da ferramenta devem ser um objeto.' };
  const errors = [];
  check(schema, value, 'argumentos', errors);
  return errors.length ? { ok: false, message: `Argumentos inválidos: ${errors.join(' ')}` } : { ok: true };
}
