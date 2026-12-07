import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import axios from 'axios';
import { AttributionGatewayController } from './attribution.gateway.controller';
import { ZomaAttributionService } from './zoma-attribution.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('ZomaAttributionService & AttributionGatewayController', () => {
  let service: ZomaAttributionService;
  let controller: AttributionGatewayController;
  let postSpy: jest.SpyInstance;
  const originalEnv = process.env;

  const testApiUrl = 'https://zoma.example.test';
  const testPackage = 'com.example.rental';
  const testJwt = 'test-app-tracking-jwt';

  beforeEach(async () => {
    jest.clearAllMocks();
    postSpy = jest.spyOn(axios, 'post');
    process.env = {
      ...originalEnv,
      ZOMAGEBEYA_API_URL: testApiUrl,
      WHEELLOL_PACKAGE_NAME: testPackage,
      ZOMAGEBEYA_WHEELLOL_TRACKING_JWT: testJwt,
    };

    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const module: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ ignoreEnvFile: true })],
      controllers: [AttributionGatewayController],
      providers: [ZomaAttributionService],
    }).compile();

    service = module.get<ZomaAttributionService>(ZomaAttributionService);
    controller = module.get<AttributionGatewayController>(
      AttributionGatewayController,
    );
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('skips organic installs without calling ZomaGebeya', async () => {
    await service.reportInstall(
      'utm_source=google-play&utm_medium=organic',
      1789600000,
    );

    expect(postSpy).not.toHaveBeenCalled();
  });

  it('skips incomplete referrer data without calling ZomaGebeya', async () => {
    await service.reportInstall('', 1789600000);
    await service.reportInstall('utm_source=zomagebeya', Number.NaN);

    expect(postSpy).not.toHaveBeenCalled();
  });

  it('skips forwarding when required env vars are missing', async () => {
    delete process.env.ZOMAGEBEYA_API_URL;
    delete process.env.WHEELLOL_PACKAGE_NAME;
    delete process.env.ZOMAGEBEYA_WHEELLOL_TRACKING_JWT;

    await service.reportInstall(
      'utm_source=zomagebeya&utm_medium=referral&utm_campaign=ref123',
      1789600000,
    );

    expect(postSpy).not.toHaveBeenCalled();
  });

  it('forwards ZomaGebeya referral installs using env config and X-Install-Track-Secret', async () => {
    postSpy.mockResolvedValue({
      status: 201,
      data: { status: 'success' },
    });

    const referrerUrl =
      'utm_source=zomagebeya&utm_medium=referral&utm_campaign=ref123';
    await service.reportInstall(referrerUrl, 1789600000.9);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith(
      `${testApiUrl}/api/v1/googleplay/${testPackage}/track`,
      {
        referrerData: {
          referrer_url: referrerUrl,
          install_begin_timestamp: 1789600000,
        },
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'X-Install-Track-Secret': testJwt,
        },
        timeout: 5000,
      },
    );
  });

  it('handles upstream HTTP errors gracefully without throwing', async () => {
    mockedAxios.isAxiosError.mockReturnValue(true);
    postSpy.mockRejectedValue({
      isAxiosError: true,
      message: 'Request failed with status code 401',
      response: {
        status: 401,
        headers: { 'retry-after': '60' },
        data: { message: 'Invalid or revoked app tracking token.' },
      },
    });

    await expect(
      service.reportInstall(
        'utm_source=zomagebeya&utm_medium=referral&utm_campaign=ref123',
        1789600000,
      ),
    ).resolves.toBeUndefined();
  });

  it('returns immediate success from AttributionGatewayController', () => {
    const spy = jest
      .spyOn(service, 'reportInstall')
      .mockResolvedValue(undefined);

    const response = controller.reportInstall({
      referrer_url:
        'utm_source=zomagebeya&utm_medium=referral&utm_campaign=ref123',
      install_begin_timestamp: 1789600000,
    });

    expect(response).toEqual({
      success: true,
      message: 'Install report received',
      data: undefined,
      pagination: undefined,
    });
    expect(spy).toHaveBeenCalledWith(
      'utm_source=zomagebeya&utm_medium=referral&utm_campaign=ref123',
      1789600000,
    );
  });
});
