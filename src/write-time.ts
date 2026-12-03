export function afterWriteTime(field: string, value: string, at: number | string): string | undefined {
  const writeTime = typeof at === 'number' ? at : Date.parse(at);
  if (Number.isFinite(writeTime) && Date.parse(value) > writeTime) {
    const atText = typeof at === 'number' ? new Date(at).toISOString() : at;
    return `\`${field}\` ${value} is after the write time \`at\` ${atText}`;
  }
}
