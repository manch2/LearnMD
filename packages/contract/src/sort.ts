/** Same order in every language and machine, unlike `localeCompare`: devices must agree when they merge. */
export const byCode = (a: string, b: string) => Number(a > b) - Number(a < b);
