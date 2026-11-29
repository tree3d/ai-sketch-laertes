export interface LoraSelection {
  name: string;
  strength: number;
}

export function validLoraStack(stack: LoraSelection[]): boolean {
  const names = stack.map(({ name }) => name.replace(/\\/g, '/'));
  return (
    stack.length <= 16 &&
    new Set(names).size === names.length &&
    stack.every(
      ({ name, strength }) =>
        !!name && Number.isFinite(strength) && strength >= -100 && strength <= 100,
    )
  );
}
