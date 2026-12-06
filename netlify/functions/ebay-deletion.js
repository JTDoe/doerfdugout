const crypto = require("node:crypto");

exports.handler = async (event) => {
  const method = (event.httpMethod || "").toUpperCase();

  if (method === "GET") {
    const challengeCode = event.queryStringParameters?.challenge_code;
    const verificationToken = process.env.EBAY_DELETION_VERIFICATION_TOKEN;
    const endpoint = process.env.EBAY_DELETION_ENDPOINT;

    if (!challengeCode || !verificationToken || !endpoint) {
      return { statusCode: 400, body: "Missing challenge configuration" };
    }

    const challengeResponse = crypto
      .createHash("sha256")
      .update(challengeCode, "utf8")
      .update(verificationToken, "utf8")
      .update(endpoint, "utf8")
      .digest("hex");

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeResponse }),
    };
  }

  if (method === "POST") {
    // Do not retain notification payloads or buyer information.
    // Signature verification and account-specific deletion handling will be
    // added before enabling persistent eBay account data in this application.
    return { statusCode: 204, body: "" };
  }

  return {
    statusCode: 405,
    headers: { Allow: "GET, POST" },
    body: "Method not allowed",
  };
};
