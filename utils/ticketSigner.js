const crypto = require('crypto');

const getSecret = () => {
  if (!process.env.TICKET_SECRET) {
    throw new Error('TICKET_SECRET environment variable is missing');
  }
  return process.env.TICKET_SECRET;
};

const generateTicketCode = () => {
  return `FEST-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
};

const signTicket = ({ ticketCode, eventId, userId, quantity }) => {
  const payload = `${ticketCode}.${eventId}.${userId}.${quantity}`;
  return crypto
    .createHmac('sha256', getSecret())
    .update(payload)
    .digest('hex');
};

const verifyTicketSignature = ({
  ticketCode,
  eventId,
  userId,
  quantity,
  signature,
}) => {
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false;
  }

  const expected = signTicket({ ticketCode, eventId, userId, quantity });
  const expectedBuf = Buffer.from(expected, 'hex');
  const providedBuf = Buffer.from(signature, 'hex');

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
};

module.exports = { generateTicketCode, signTicket, verifyTicketSignature };