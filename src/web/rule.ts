// The editor accepts arithmetic and boolean expressions over a fixed set of numeric signals.
// Nothing in a shared document is passed to the JavaScript engine as code.
export type Signals = Record<string, number>;
type Read = (values: Signals) => number;
const precedence = new Map([
  ["||", 1],
  ["&&", 2],
  ["==", 3],
  ["!=", 3],
  [">", 4],
  ["<", 4],
  [">=", 4],
  ["<=", 4],
  ["+", 5],
  ["-", 5],
  ["*", 6],
  ["/", 6],
]);

function calculate(op: string, a: number, b: number) {
  // A missing face must never look like a head facing straight ahead, even under negation.
  if (op === "||" && ((Number.isFinite(a) && a) || (Number.isFinite(b) && b))) return 1;
  if (op === "&&" && (a === 0 || b === 0)) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? NaN : a / b;
    case ">":
      return Number(a > b);
    case "<":
      return Number(a < b);
    case ">=":
      return Number(a >= b);
    case "<=":
      return Number(a <= b);
    case "==":
      return Number(a === b);
    case "!=":
      return Number(a !== b);
    case "&&":
      return 1;
    case "||":
      return 0;
    default:
      throw new Error("Unknown operator");
  }
}

export function compileRule(source: string, allowed: string[]) {
  if (typeof source !== "string" || !source.trim() || source.length > 300)
    throw new Error("Write a rule between 1 and 300 characters.");
  const tokens = source.match(/[A-Za-z][A-Za-z0-9.]*|(?:\d+\.?\d*|\.\d+)|&&|\|\||==|!=|<=|>=|\S/g)!;
  if (tokens.length > 100) throw new Error("Use at most 100 tokens in a rule.");
  const used = new Set<string>();
  let i = 0;
  function operand(): Read {
    const token = tokens[i++];
    if (!token) throw new Error("Expected a signal or number.");
    if (token === "(" || token === "abs") {
      if (token === "abs" && tokens[i++] !== "(") throw new Error("Use abs(signal).");
      const inner = parse(1);
      if (tokens[i++] !== ")") throw new Error("Missing closing parenthesis.");
      return token === "abs" ? (values) => Math.abs(inner(values)) : inner;
    }
    if (token === "-" || token === "!") {
      const read = operand();
      return (values) => {
        const x = read(values);
        return !Number.isFinite(x) ? NaN : token === "-" ? -x : Number(!x);
      };
    }
    if (Number.isFinite(Number(token))) return () => Number(token);
    if (!allowed.includes(token))
      throw new Error("Unknown or disabled signal “" + token + "”. Select its model or change the rule.");
    used.add(token);
    return (values) => (Object.hasOwn(values, token) ? values[token] : NaN);
  }
  function parse(min: number): Read {
    let left = operand();
    while ((precedence.get(tokens[i]) ?? 0) >= min) {
      const op = tokens[i++];
      const a = left,
        b = parse(precedence.get(op)! + 1);
      left = (values) => calculate(op, a(values), b(values));
    }
    return left;
  }
  const evaluate = parse(1);
  if (i !== tokens.length)
    throw new Error("Unexpected “" + tokens[i] + "”. Use && or || to combine conditions.");
  if (!used.size) throw new Error("Use at least one model signal.");
  return {
    signals: [...used],
    matches(values: Signals) {
      const value = evaluate(values);
      return Number.isFinite(value) && value !== 0;
    },
  };
}
