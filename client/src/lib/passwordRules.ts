/**
 * The password rules, shown on forms. The server checks them; these lines only explain them.
 */
export const MIN_PASSWORD_LENGTH = 12

export const PASSWORD_RULES = [
  `At least ${MIN_PASSWORD_LENGTH} characters`,
  'Not a common password or a word like "Password" or "Summer" with numbers added',
  'Not your name or email address',
]
