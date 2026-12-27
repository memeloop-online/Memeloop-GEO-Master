export function questionIntent(label: string) {
  switch (label) {
    case "compare":
      return "comparison";
    case "explore":
      return "discovery";
    default:
      return label;
  }
}
