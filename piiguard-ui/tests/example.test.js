
import { describe, test, expect } from 'vitest';
import {
  detectEmail,
  detectPhone,
  isValidCardNumber,
  detectAadhaar
} from '../src/detection.js';
describe('PIIGuard Email Detection', () => {

  test('should detect a Gmail address', () => {
    const input = 'Contact me at test@gmail.com';
    expect(detectEmail(input)).toEqual(['test@gmail.com']);
  });

  test('should detect a Yahoo email', () => {
    expect(detectEmail('Contact: user@yahoo.com'))
      .toEqual(['user@yahoo.com']);
  });

  test('should detect multiple email addresses', () => {
    const input = 'test@gmail.com and user@yahoo.com';
    expect(detectEmail(input)).toEqual([
      'test@gmail.com',
      'user@yahoo.com'
    ]);
  });

  test('should return an empty array when no email exists', () => {
    expect(detectEmail('Hello, how are you?')).toEqual([]);
  });

  test('should not detect an email without a valid top-level domain', () => {
    expect(detectEmail('Contact: user@gmail')).toEqual([]);
  });

  test('should remove duplicate email addresses', () => {
    const input = 'test@gmail.com and test@gmail.com';
    expect(detectEmail(input)).toEqual(['test@gmail.com']);
  });

  test('should reject an email with consecutive dots in username', () => {
    expect(detectEmail('test..user@gmail.com')).toEqual([]);
  });

  test('should reject an email with a leading dot', () => {
    expect(detectEmail('.test@gmail.com')).toEqual([]);
  });

  test('should reject an email with a trailing dot in username', () => {
    expect(detectEmail('test.@gmail.com')).toEqual([]);
  });


  test('should reject an email followed by invalid characters', () => {
    expect(detectEmail('test@gmail.com_extra')).toEqual([]);
  });

  test('should reject an email with an invalid domain hyphen', () => {
    expect(detectEmail('test@-gmail.com')).toEqual([]);
  });

  test('should detect an Indian mobile number', () => {
    const input = 'Contact me at 9876543210';

    expect(detectPhone(input)).toEqual(['9876543210']);
  });

  test('should detect a phone number with +91 prefix', () => {
    expect(detectPhone('Call +91 9876543210'))
      .toEqual(['+91 9876543210']);
  });

  test('should detect a phone number with 0 prefix', () => {
    expect(detectPhone('Call 09876543210'))
      .toEqual(['09876543210']);
  });

  test('should detect a phone number with hyphen separator', () => {
    expect(detectPhone('Call +91-9876543210'))
      .toEqual(['+91-9876543210']);
  });


  test('should ignore a customer ID', () => {
    expect(detectPhone('Customer ID: 9876543210')).toEqual([]);
  });

  test('should ignore an employee ID', () => {
    expect(detectPhone('Employee ID: 9876543210')).toEqual([]);
  });

  test('should ignore a transaction ID', () => {
    expect(detectPhone('Transaction ID: 9876543210')).toEqual([]);
  });


  test('should return empty array when no phone number exists', () => {
    expect(detectPhone('Hello, how are you?')).toEqual([]);
  });

  test('should detect multiple phone numbers', () => {
    const input = '9876543210 and 9123456789';

    expect(detectPhone(input)).toEqual([
      '9876543210',
      '9123456789'
    ]);
  });

  test('should not detect a number with fewer than 10 digits', () => {
    expect(detectPhone('Call 987654321')).toEqual([]);
  });

  test('should detect repeated phone numbers', () => {
    const input = '9876543210 and 9876543210';

    expect(detectPhone(input)).toEqual([
      '9876543210',
      '9876543210'
    ]);
  });
  test('should ignore an order ID', () => {
    expect(detectPhone('Order ID: 9876543210')).toEqual([]);
  });

  test('should ignore a reference number', () => {
    expect(detectPhone('Reference Number: 9876543210')).toEqual([]);
  });

  test('should ignore a product code', () => {
    expect(detectPhone('Product Code: 9876543210')).toEqual([]);
  });

  test('should validate a valid credit card number', () => {
    expect(isValidCardNumber('4111111111111111')).toBe(true);
  });

  test('should reject an invalid credit card number', () => {
    expect(isValidCardNumber('1234567890123456')).toBe(false);
  });

  test('should validate a card number containing spaces', () => {
    expect(isValidCardNumber('4111 1111 1111 1111')).toBe(true);
  });

  test('should validate a card number containing hyphens', () => {
    expect(isValidCardNumber('4111-1111-1111-1111')).toBe(true);
  });

  test('should reject a card number shorter than 13 digits', () => {
    expect(isValidCardNumber('123456789012')).toBe(false);
  });

  test('should reject a card number longer than 19 digits', () => {
    expect(isValidCardNumber('41111111111111111111')).toBe(false);
  });

  test('should reject an empty card number', () => {
    expect(isValidCardNumber('')).toBe(false);
  });


  test('should detect a 12-digit Aadhaar number', () => {
    expect(detectAadhaar('Aadhaar: 458912348901'))
      .toEqual(['458912348901']);
  });

  test('should detect Aadhaar with spaces', () => {
    expect(detectAadhaar('Aadhaar: 4589 1234 8901'))
      .toEqual(['4589 1234 8901']);
  });

  test('should detect Aadhaar with hyphens', () => {
    expect(detectAadhaar('Aadhaar: 4589-1234-8901'))
      .toEqual(['4589-1234-8901']);
  });


  test('should reject an Aadhaar number with fewer than 12 digits', () => {
    expect(detectAadhaar('12345678901')).toEqual([]);
  });

  test('should reject an Aadhaar number with more than 12 digits', () => {
    expect(detectAadhaar('1234567890123')).toEqual([]);
  });

  test('should return an empty array when no Aadhaar exists', () => {
    expect(detectAadhaar('Hello, how are you?')).toEqual([]);
  });

  test('should detect multiple Aadhaar numbers', () => {
    const input = '458912348901 and 123456789012';

    expect(detectAadhaar(input)).toEqual([
      '458912348901',
      '123456789012'
    ]);
  });




});
