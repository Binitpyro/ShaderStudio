export const MATH_FUNCTIONS_WHITELIST = new Set([
  "sin", "cos", "tan", "asin", "acos", "atan", "atan2",
  "sinh", "cosh", "tanh", "asinh", "acosh", "atanh",
  "pow", "exp", "log", "exp2", "log2", "sqrt", "inversesqrt",
  "abs", "sign", "floor", "ceil", "round", "trunc", "fract", "mod",
  "min", "max", "clamp", "mix", "step", "smoothstep",
  "length", "distance", "dot", "cross", "normalize", "reflect", "refract",
  "dFdx", "dFdy", "fwidth", "radians", "degrees",
  "vec2", "vec3", "vec4", "float"
])

export const MATH_GLOBALS_WHITELIST = new Set([
  "uv", "time", "u_time", "resolution", "u_resolution",
  "a", "b", "c", "d", "x", "y", "z", "w",
  "PI", "TAU", "E"
])

export interface MathValidationResult {
  isValid: boolean
  error: string | null
  tokens?: string[]
  outputType?: "float" | "vec2" | "vec3" | "vec4"
  referencedInputs?: string[]
}

export function validateMathExpression(
  expression: string,
  declaredInputs: string[] = []
): MathValidationResult {
  const trimmed = expression.trim()
  if (!trimmed) {
    return {
      isValid: false,
      error: "Expression cannot be empty.",
      referencedInputs: [],
    }
  }

  // 1. Check Parenthesis Balance
  let parenDepth = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === "(") {
      parenDepth++
    } else if (ch === ")") {
      parenDepth--
      if (parenDepth < 0) {
        return {
          isValid: false,
          error: `Unexpected closing parenthesis ')' at column ${i + 1}.`,
          referencedInputs: [],
        }
      }
    }
  }
  if (parenDepth > 0) {
    return {
      isValid: false,
      error: `Unmatched opening parenthesis '(' (missing ${parenDepth} closing parenthesis).`,
      referencedInputs: [],
    }
  }

  // 2. Tokenize expression (supports integer, decimal, and scientific notation literals)
  const tokenRegex = /\s*([0-9]+(?:\.[0-9]*)?(?:[eE][+-]?[0-9]+)?|\.[0-9]+(?:[eE][+-]?[0-9]+)?|[a-zA-Z_][a-zA-Z0-9_]*|\+\+|--|[-+*/%,()]|\.|\S)\s*/g
  const tokens: string[] = []
  let match: RegExpExecArray | null

  while ((match = tokenRegex.exec(trimmed)) !== null) {
    tokens.push(match[1])
  }

  // 3. Operator, delimiter, and function grammar checks
  const binaryOps = new Set(["+", "-", "*", "/", "%"])
  const allowedPunctuation = new Set(["(", ")", ",", "."])
  const referencedInputs: string[] = []
  const inputSet = new Set([...MATH_GLOBALS_WHITELIST, ...declaredInputs])
  const isNumberTok = (t: string) => /^[0-9]/.test(t) || /^\.[0-9]/.test(t)
  const isIdentTok = (t: string) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(t)

  // Check starting / ending tokens
  if (tokens.length > 0) {
    const first = tokens[0]
    if (first === "*" || first === "/" || first === "%" || first === ",") {
      return {
        isValid: false,
        error: `Expression cannot start with operator '${first}'.`,
        tokens,
        referencedInputs: [],
      }
    }
    const last = tokens[tokens.length - 1]
    if (binaryOps.has(last) || last === ",") {
      return {
        isValid: false,
        error: `Expression cannot end with an operator '${last}'.`,
        tokens,
        referencedInputs: [],
      }
    }
    if (last === ".") {
      return {
        isValid: false,
        error: "Expression cannot end with a dot '.'.",
        tokens,
        referencedInputs: [],
      }
    }
  }

  const parenStack: Array<{ isCall: boolean }> = []

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    const prevTok = tokens[i - 1]
    const nextTok = tokens[i + 1]

    // Check for illegal characters or unhandled tokens
    if (
      !binaryOps.has(tok) &&
      !allowedPunctuation.has(tok) &&
      !isNumberTok(tok) &&
      !isIdentTok(tok)
    ) {
      return {
        isValid: false,
        error: `Unexpected character or token '${tok}'.`,
        tokens,
        referencedInputs: [],
      }
    }

    if (tok === "(") {
      const isCall = Boolean(prevTok && isIdentTok(prevTok))
      if (nextTok === ")") {
        return {
          isValid: false,
          error: "Empty parentheses '()' are not allowed.",
          tokens,
          referencedInputs: [],
        }
      }
      if (nextTok === "*" || nextTok === "/" || nextTok === "%") {
        return {
          isValid: false,
          error: `Unexpected operator '${nextTok}' after '('.`,
          tokens,
          referencedInputs: [],
        }
      }
      parenStack.push({ isCall })
      continue
    }

    if (tok === ")") {
      parenStack.pop()
      if (
        nextTok &&
        (nextTok === "(" || isNumberTok(nextTok) || isIdentTok(nextTok))
      ) {
        return {
          isValid: false,
          error: `Unexpected adjacent token '${nextTok}' after ')'. Missing operator?`,
          tokens,
          referencedInputs: [],
        }
      }
      continue
    }

    if (tok === ",") {
      const top = parenStack[parenStack.length - 1]
      if (!top || !top.isCall) {
        return {
          isValid: false,
          error: "Commas are only valid inside function call argument lists.",
          tokens,
          referencedInputs: [],
        }
      }
      if (
        prevTok === "(" ||
        prevTok === "," ||
        binaryOps.has(prevTok) ||
        nextTok === ")" ||
        nextTok === "," ||
        nextTok === "*" ||
        nextTok === "/" ||
        nextTok === "%"
      ) {
        return {
          isValid: false,
          error: "Invalid comma or missing argument in function call.",
          tokens,
          referencedInputs: [],
        }
      }
      continue
    }

    // Dot checks (swizzle accessor)
    if (tok === ".") {
      if (i === tokens.length - 1) {
        return {
          isValid: false,
          error: "Expression cannot end with a dot '.'.",
          tokens,
          referencedInputs: [],
        }
      }
      if (i === 0 || (!isIdentTok(prevTok) && prevTok !== ")")) {
        return {
          isValid: false,
          error: "Invalid placement of dot '.'.",
          tokens,
          referencedInputs: [],
        }
      }
      if (!nextTok || !/^[xyzwrgba]{1,4}$/.test(nextTok)) {
        return {
          isValid: false,
          error: `Invalid swizzle component '.${nextTok || ""}'.`,
          tokens,
          referencedInputs: [],
        }
      }
      continue
    }

    // Binary / unary operator checks
    if (binaryOps.has(tok)) {
      if (nextTok && (nextTok === "*" || nextTok === "/" || nextTok === "%" || nextTok === ")" || nextTok === ",")) {
        return {
          isValid: false,
          error: `Unexpected consecutive operator '${tok} ${nextTok}'.`,
          tokens,
          referencedInputs: [],
        }
      }
      continue
    }

    // Number literal
    if (isNumberTok(tok)) {
      if (isNaN(Number(tok))) {
        return {
          isValid: false,
          error: `Invalid numeric literal '${tok}'.`,
          tokens,
          referencedInputs: [],
        }
      }
      if (nextTok && (nextTok === "(" || isNumberTok(nextTok) || isIdentTok(nextTok))) {
        return {
          isValid: false,
          error: `Unexpected adjacent token '${nextTok}' after '${tok}'. Missing operator?`,
          tokens,
          referencedInputs: [],
        }
      }
      continue
    }

    // Identifiers and functions
    if (isIdentTok(tok)) {
      // Check if this token is a swizzle following a dot (e.g. uv.x)
      if (i > 0 && prevTok === ".") {
        if (!/^[xyzwrgba]{1,4}$/.test(tok)) {
          return {
            isValid: false,
            error: `Invalid swizzle component '.${tok}'.`,
            tokens,
            referencedInputs: [],
          }
        }
        if (nextTok && (nextTok === "(" || isNumberTok(nextTok) || isIdentTok(nextTok))) {
          return {
            isValid: false,
            error: `Unexpected adjacent token '${nextTok}' after '.${tok}'. Missing operator?`,
            tokens,
            referencedInputs: [],
          }
        }
        continue
      }

      // Check if function call
      if (nextTok === "(") {
        if (!MATH_FUNCTIONS_WHITELIST.has(tok)) {
          return {
            isValid: false,
            error: `Function '${tok}()' is not permitted. Only whitelisted GLSL/WGSL math functions are allowed.`,
            tokens,
            referencedInputs: [],
          }
        }
      } else {
        // Variable / identifier
        if (!inputSet.has(tok)) {
          return {
            isValid: false,
            error: `Unknown identifier '${tok}'. Declare it as an input port or use a standard variable (uv, time, resolution).`,
            tokens,
            referencedInputs: [],
          }
        }
        if (nextTok && (nextTok === "(" || isNumberTok(nextTok) || isIdentTok(nextTok))) {
          return {
            isValid: false,
            error: `Unexpected adjacent token '${nextTok}' after '${tok}'. Missing operator?`,
            tokens,
            referencedInputs: [],
          }
        }
        if (declaredInputs.includes(tok) && !referencedInputs.includes(tok)) {
          referencedInputs.push(tok)
        }
      }
    }
  }

  // 4. Structured type inference over token stream
  const inferredType = inferMathExpressionType(tokens)

  return {
    isValid: true,
    error: null,
    tokens,
    outputType: inferredType,
    referencedInputs,
  }
}

type MathType = "float" | "vec2" | "vec3" | "vec4"

const SCALAR_RETURN_FNS = new Set(["length", "distance", "dot", "float"])

function promoteMathType(a: MathType, b: MathType): MathType {
  if (a === "float") return b
  if (b === "float") return a
  const rank: Record<MathType, number> = { float: 1, vec2: 2, vec3: 3, vec4: 4 }
  return rank[a] >= rank[b] ? a : b
}

function inferMathExpressionType(tokens: string[]): MathType {
  let pos = 0

  const parseExpr = (): MathType => {
    let left = parseTerm()
    while (tokens[pos] === "+" || tokens[pos] === "-") {
      pos++
      const right = parseTerm()
      left = promoteMathType(left, right)
    }
    return left
  }

  const parseTerm = (): MathType => {
    let left = parseUnary()
    while (tokens[pos] === "*" || tokens[pos] === "/" || tokens[pos] === "%") {
      pos++
      const right = parseUnary()
      left = promoteMathType(left, right)
    }
    return left
  }

  const parseUnary = (): MathType => {
    if (tokens[pos] === "+" || tokens[pos] === "-") {
      pos++
      return parseUnary()
    }
    return parsePostfix()
  }

  const parsePostfix = (): MathType => {
    let type = parsePrimary()
    while (tokens[pos] === ".") {
      pos++ // '.'
      const swizzle = tokens[pos] || ""
      pos++
      if (swizzle.length === 1) type = "float"
      else if (swizzle.length === 2) type = "vec2"
      else if (swizzle.length === 3) type = "vec3"
      else if (swizzle.length === 4) type = "vec4"
    }
    return type
  }

  const parsePrimary = (): MathType => {
    const tok = tokens[pos]
    if (!tok) return "float"
    if (tok === "(") {
      pos++
      const inner = parseExpr()
      if (tokens[pos] === ")") pos++
      return inner
    }
    if (/^[0-9]/.test(tok) || /^\.[0-9]/.test(tok)) {
      pos++
      return "float"
    }
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tok)) {
      pos++
      if (tokens[pos] === "(") {
        pos++ // '('
        const argTypes: MathType[] = []
        while (pos < tokens.length && tokens[pos] !== ")") {
          argTypes.push(parseExpr())
          if (tokens[pos] === ",") pos++
          else break
        }
        if (tokens[pos] === ")") pos++
        if (tok === "vec2") return "vec2"
        if (tok === "vec3" || tok === "cross") return "vec3"
        if (tok === "vec4") return "vec4"
        if (SCALAR_RETURN_FNS.has(tok)) return "float"
        return argTypes.reduce<MathType>((acc, t) => promoteMathType(acc, t), "float")
      }
      if (tok === "uv" || tok === "resolution" || tok === "u_resolution") {
        return "vec2"
      }
      return "float"
    }
    pos++
    return "float"
  }

  return parseExpr()
}

export function compileMathExpressionToGlsl(
  expression: string,
  varName = "expr_out",
  type: "float" | "vec2" | "vec3" | "vec4" = "float"
): string {
  const translated = expression
    .replace(/\bf32\s*\(/g, "float(")
    .replace(/\batan2\s*\(/g, "atan(")
    .replace(/\bdpdx\s*\(/g, "dFdx(")
    .replace(/\bdpdy\s*\(/g, "dFdy(")
    .replace(/\binverseSqrt\s*\(/g, "inversesqrt(")
  return `${type} ${varName} = ${translated};`
}

function replaceAtanFunctions(str: string): string {
  const matches = [...str.matchAll(/\batan\b\s*\(/g)]
  if (matches.length === 0) return str

  let result = str
  // Iterate right-to-left so string indices remain valid
  for (let m = matches.length - 1; m >= 0; m--) {
    const match = matches[m]
    const startIndex = match.index!
    const openParenIndex = startIndex + match[0].length - 1

    let depth = 0
    let topLevelCommas = 0
    let closeParenIndex = -1

    for (let i = openParenIndex + 1; i < result.length; i++) {
      const char = result[i]
      if (char === "(") {
        depth++
      } else if (char === ")") {
        if (depth === 0) {
          closeParenIndex = i
          break
        }
        depth--
      } else if (char === "," && depth === 0) {
        topLevelCommas++
      }
    }

    if (closeParenIndex !== -1 && topLevelCommas === 1) {
      result = result.slice(0, startIndex) + "atan2" + result.slice(startIndex + 4)
    }
  }
  return result
}

function replaceModFunctions(str: string): string {
  let result = str
  let safetyLimit = 100
  while (safetyLimit-- > 0) {
    const modMatches = [...result.matchAll(/\bmod\b\s*\(/g)]
    if (modMatches.length === 0) break

    const lastMatch = modMatches[modMatches.length - 1]
    const startIndex = lastMatch.index!
    const openParenIndex = startIndex + lastMatch[0].length - 1

    let depth = 0
    let commaIndex = -1
    let closeParenIndex = -1

    for (let i = openParenIndex + 1; i < result.length; i++) {
      const char = result[i]
      if (char === "(") {
        depth++
      } else if (char === ")") {
        if (depth === 0) {
          closeParenIndex = i
          break
        }
        depth--
      } else if (char === "," && depth === 0) {
        if (commaIndex === -1) {
          commaIndex = i
        }
      }
    }

    if (commaIndex !== -1 && closeParenIndex !== -1) {
      const arg1 = result.slice(openParenIndex + 1, commaIndex).trim()
      const arg2 = result.slice(commaIndex + 1, closeParenIndex).trim()
      const replacement = `((${arg1}) % (${arg2}))`
      result = result.slice(0, startIndex) + replacement + result.slice(closeParenIndex + 1)
    } else {
      break
    }
  }
  return result
}

export function compileMathExpressionToWgsl(
  expression: string,
  varName = "expr_out",
  type: "float" | "vec2" | "vec3" | "vec4" = "float"
): string {
  let translated = expression

  // Convert 2-argument atan(y, x) to atan2(y, x), while preserving 1-argument atan(x)
  translated = replaceAtanFunctions(translated)

  // Convert mod(a, b) to ((a) % (b)) supporting nested function calls
  translated = replaceModFunctions(translated)

  // Map GLSL built-ins / casts to WGSL equivalents
  translated = translated
    .replace(/\bfloat\s*\(/g, "f32(")
    .replace(/\bdFdx\s*\(/g, "dpdx(")
    .replace(/\bdFdy\s*\(/g, "dpdy(")
    .replace(/\binversesqrt\s*\(/g, "inverseSqrt(")

  const wgslType =
    type === "float"
      ? "f32"
      : type === "vec2"
      ? "vec2<f32>"
      : type === "vec3"
      ? "vec3<f32>"
      : "vec4<f32>"

  return `let ${varName}: ${wgslType} = ${translated};`
}
