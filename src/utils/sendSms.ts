import axios, { AxiosResponse } from 'axios';

interface AfroMessageResponse {
  acknowledge: 'success' | 'error';
  message?: string;
  [key: string]: any;
}

/** Normalize an Ethiopian mobile number to E.164 (+2519XXXXXXXX / +2517XXXXXXXX). Throws on invalid input. */
export function normalizeEthiopianPhone(phone: string): string {
  const cleaned = String(phone ?? '').replace(/[\s\-()]/g, '');
  const match = cleaned.match(/^(?:\+251|251|0)?([79]\d{8})$/);
  if (!match) {
    throw new Error(`Invalid Ethiopian phone number: ${phone}`);
  }
  return `+251${match[1]}`;
}

/**
 * Sends an SMS message using the AfroMessage API.
 * Throws on missing config, invalid phone, or provider rejection —
 * callers must surface the failure instead of reporting success.
 */
export async function sendSms(message: string, phone: string): Promise<void> {
  const text = /^\d{6}$/.test(message)
    ? `Your Wheellol verification code is ${message}. It expires in 10 minutes. Do not share it with anyone.`
    : message;
  const baseUrl = 'https://api.afromessage.com/api/send';
  const token = process.env.AFRO_MESSAGE_API_KEY;
  if (!token) {
    throw new Error(
      'AFRO_MESSAGE_API_KEY is not defined in environment variables.',
    );
  }
  const to = normalizeEthiopianPhone(phone);
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const body = { to, message: text, sender: process.env.AFRO_SENDER || 'AfriDATAi' };
  try {
    const result: AxiosResponse<AfroMessageResponse> = await axios.post(
      baseUrl,
      body,
      { headers },
    );
    if (result.status === 200) {
      const json = result.data;
      if (json.acknowledge === 'success') {
        console.log('SMS sent successfully via AfroMessage');
      } else {
        throw new Error(`AfroMessage rejected SMS: ${JSON.stringify(json)}`);
      }
    } else {
      throw new Error(
        `AfroMessage HTTP ${result.status}: ${JSON.stringify(result.data)}`,
      );
    }
  } catch (error: any) {
    console.error(
      'Error sending SMS:',
      error?.response?.data || error.message || error,
    );
    throw error;
  }
}
