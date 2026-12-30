/** Collect one code from SIP keypad events: six digits unless told otherwise. */
export class VerificationKeypad {
  private digits = "";

  constructor(private readonly length = 6) {}

  add(digit: string): string | null {
    if (digit === "*") {
      this.digits = "";
      return null;
    }
    if (!/^[0-9]$/.test(digit)) return null;
    this.digits += digit;
    if (this.digits.length < this.length) return null;
    const code = this.digits;
    this.digits = "";
    return code;
  }
}
