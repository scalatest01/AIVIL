// The same ranks as the server's scope.js.
export const rankOf = (score) => (score >= 80 ? "Trusted" : score >= 60 ? "Good standing" : score >= 40 ? "Warning" : score >= 20 ? "Restricted" : "Suspension level");
