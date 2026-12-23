// An error whose message is safe to show to the user.
// Any other error is treated as internal and is never shown.
class UserError extends Error {}

module.exports = { UserError };