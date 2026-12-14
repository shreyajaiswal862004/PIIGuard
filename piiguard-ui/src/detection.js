
function detectEmail(text) {
    const emailPattern =
        /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

    const matches = [...text.matchAll(emailPattern)];

    const emails = matches.filter((match) => {
        const email = match[0];
        const [local, domain] = email.split("@");

        // Check username
        if (
            !local ||
            local.startsWith(".") ||
            local.endsWith(".") ||
            local.includes("..")
        ) {
            return false;
        }

        // Check domain
        const domainParts = domain.split(".");

        if (
            domainParts.length === 1 ||
            domainParts.some(
                (part) => !/^(?:[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)$/i.test(part)
            )
        ) {
            return false;
        }

        // Prevent partial matches
        const lineStart = text.lastIndexOf("\n", match.index - 1) + 1;
        const before = text.slice(lineStart, match.index);

        const after = text.slice(
            match.index + email.length,
            text.indexOf("\n", match.index) === -1
                ? text.length
                : text.indexOf("\n", match.index)
        );

        if (/^[A-Z0-9._%+-]/i.test(after)) {
            return false;
        }

        return true;
    });

    return [...new Set(emails.map((match) => match[0]))];
}

function detectPhone(text) {
    const phonePattern = /(?<!\d)(?:\+91[\s-]?|91[\s-]?|0)?[6-9]\d{9}(?!\d)/g;

    const phones = text.matchAll(phonePattern);
    const results = [];

    for (const match of phones) {
        const phone = match[0];
        const start = match.index;

        // Check the text immediately before the number
        const precedingText = text.slice(
            Math.max(0, start - 30),
            start
        );

        // Ignore numbers labeled as IDs or reference numbers
        const isIdContext =
            /\b(customer\s*id|employee\s*id|order\s*id|transaction\s*id|reference\s*number|product\s*code)\s*[:#-]?\s*$/i.test(precedingText);

        if (!isIdContext) {
            results.push(phone);
        }
    }

    return results;
}

function isValidCardNumber(cardNumber) {
    const digits = cardNumber.replace(/\D/g, "");

    let sum = 0;
    let doubleDigit = false;

    for (let i = digits.length - 1; i >= 0; i--) {
        let digit = Number(digits[i]);

        if (doubleDigit) {
            digit = digit * 2;

            if (digit > 9) {
                digit = digit - 9;
            }
        }

        sum += digit;
        doubleDigit = !doubleDigit;
    }

    return digits.length >= 13 &&
        digits.length <= 19 &&
        sum % 10 === 0;
}


function detectAadhaar(text) {
    const aadhaarPattern = /(?<!\d)(?:\d{4}[\s-]?\d{4}[\s-]?\d{4})(?!\d)/g;

    return text.match(aadhaarPattern) || [];
}


export {
    detectEmail,
    detectPhone,
    isValidCardNumber,
    detectAadhaar
};
