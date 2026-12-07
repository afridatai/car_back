import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

interface ZomaConfig {
  apiUrl: string;
  packageName: string;
  trackingJwt: string;
}

/**
 * Relays Android Google Play install referrer events to ZomaGebeya's
 * install attribution endpoint using env-configured values and X-Install-Track-Secret.
 */
@Injectable()
export class ZomaAttributionService {
  private readonly logger = new Logger(ZomaAttributionService.name);

  constructor(@Optional() private readonly configService?: ConfigService) {}

  private getEnv(keys: string[]): string {
    for (const key of keys) {
      const value = this.configService?.get<string>(key) ?? process.env[key];
      if (value && value.trim().length > 0) {
        return value.trim();
      }
    }
    return '';
  }

  private getConfig(): ZomaConfig {
    const apiUrl = this.getEnv(['ZOMAGEBEYA_API_URL']).replace(/\/+$/, '');
    const packageName = this.getEnv([
      'WHEELLOL_PACKAGE_NAME',
      'CAR_RENTAL_PACKAGE_NAME',
      'APP_PACKAGE_NAME',
    ]);
    const trackingJwt = this.getEnv([
      'ZOMAGEBEYA_WHEELLOL_TRACKING_JWT',
      'ZOMAGEBEYA_CAR_RENTAL_TRACKING_JWT',
      'ZOMAGEBEYA_TRACKING_JWT',
    ]);

    return { apiUrl, packageName, trackingJwt };
  }

  /**
   * Forwards a referred install to ZomaGebeya in the background.
   * Non-blocking by design: errors are logged and never rethrown to callers.
   */
  async reportInstall(
    referrerUrl: string,
    installBeginTimestamp: number,
  ): Promise<void> {
    if (!referrerUrl || !Number.isFinite(Number(installBeginTimestamp))) {
      this.logger.warn('Incomplete referrer data skipped.');
      return;
    }

    if (!referrerUrl.includes('zomagebeya')) {
      return;
    }

    const config = this.getConfig();
    if (!config.apiUrl || !config.packageName || !config.trackingJwt) {
      this.logger.error(
        'Missing ZOMAGEBEYA_API_URL, WHEELLOL_PACKAGE_NAME, or ZOMAGEBEYA_WHEELLOL_TRACKING_JWT in environment.',
      );
      return;
    }

    await this.postAttribution(config, referrerUrl, installBeginTimestamp);
  }

  private async postAttribution(
    config: ZomaConfig,
    referrerUrl: string,
    installBeginTimestamp: number,
  ): Promise<void> {
    const encodedPkg = encodeURIComponent(config.packageName);
    const targetUrl = `${config.apiUrl}/api/v1/googleplay/${encodedPkg}/track`;
    const payload = {
      referrerData: {
        referrer_url: referrerUrl,
        install_begin_timestamp: Math.trunc(Number(installBeginTimestamp)),
      },
    };

    try {
      const response = await axios.post(targetUrl, payload, {
        headers: {
          'Content-Type': 'application/json',
          'X-Install-Track-Secret': config.trackingJwt,
        },
        timeout: 5000,
      });

      this.logger.log(
        `Install successfully attributed with ZomaGebeya (status ${response.status})`,
      );
    } catch (error: unknown) {
      this.logRelayFailure(error);
    }
  }

  private logRelayFailure(error: unknown): void {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      const retryAfter = error.response?.headers?.['retry-after'] as
        | string
        | undefined;
      const errDetail = error.response?.data
        ? JSON.stringify(error.response.data)
        : error.message;
      const retryNote = retryAfter ? ` (Retry-After: ${retryAfter}s)` : '';

      this.logger.error(
        `Failed to forward install to ZomaGebeya${
          status ? ` [${status}]` : ''
        }: ${errDetail}${retryNote}`,
      );
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(`Failed to forward install to ZomaGebeya: ${message}`);
  }
}
