export function parseEnvBool(raw: string | undefined, defaultVal: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return defaultVal;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'on' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'off' || v === 'no') return false;
  return defaultVal;
}
