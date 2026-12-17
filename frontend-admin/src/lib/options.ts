export const bankNames = [
  "Access Bank",
  "Citibank Nigeria",
  "Ecobank",
  "Fidelity Bank",
  "First Bank",
  "FCMB",
  "GTBank",
  "Keystone Bank",
  "Polaris Bank",
  "Stanbic IBTC",
  "Sterling Bank",
  "UBA",
  "Union Bank",
  "Unity Bank",
  "Wema Bank",
  "Zenith Bank",
] as const;

export const bankCodes: Record<string, string> = {
  "Access Bank": "044",
  "Citibank Nigeria": "023",
  Ecobank: "050",
  "Fidelity Bank": "070",
  "First Bank": "011",
  FCMB: "214",
  GTBank: "058",
  "Keystone Bank": "082",
  "Polaris Bank": "076",
  "Stanbic IBTC": "221",
  "Sterling Bank": "232",
  UBA: "033",
  "Union Bank": "032",
  "Unity Bank": "215",
  "Wema Bank": "035",
  "Zenith Bank": "057",
};

export const relationships = ["Spouse", "Parent", "Sibling", "Friend", "Other"] as const;

export function listed(current: string, choices: readonly string[]) {
  if (current && !choices.includes(current)) return [current, ...choices];
  return [...choices];
}
