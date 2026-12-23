// auth.usecase.impl.ts
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthUseCase } from './auth.usecase';
import { AuthRepository } from './auth.repository';
import { User } from '@prisma/client';
import {
  AuthRegisterDto,
  AuthLoginDto,
  AuthTokens,
  AuthChangePasswordDto,
  AuthForgotPasswordDto,
  AuthResetPasswordDto,
  AuthVerifyEmailDto,
  AuthMfaDto,
  AuthSession,
  AuthRequestPasswordResetDto,
} from './auth.entity';
import * as bcrypt from 'bcrypt';
import { JwtService } from '@nestjs/jwt';
import { RpcException } from '@nestjs/microservices';
import { IResponse } from '../common/types';
import { uploadToSpaces } from '../config/cloudinary/upload';
import { sendSms } from '../utils/sendSms';
import { sendEmailOtp } from '../utils/sendEmail';
import { randomInt } from 'crypto';

/**
 * Generate a 6-digit numeric OTP as a string (e.g. "012345")
 */
export function generateOtp6(): string {
  const num = randomInt(0, 1_000_000); // 0..999999
  return num.toString().padStart(6, '0');
}

const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

type OtpUser = {
  id: string;
  phone?: string | null;
  otp?: string | null;
  otpExpiresAt?: Date | null;
  otpAttempts?: number | null;
  otpLastSentAt?: Date | null;
};

@Injectable()
export class AuthUseCaseImpl {
  constructor(
    private readonly authRepository: AuthRepository,
    private readonly jwtService: JwtService,
  ) {}

  private assertResendCooldown(user: OtpUser) {
    if (user.otpLastSentAt) {
      const elapsed = Date.now() - new Date(user.otpLastSentAt).getTime();
      if (elapsed < OTP_RESEND_COOLDOWN_MS) {
        const wait = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
        throw new RpcException({
          statusCode: 429,
          message: `Please wait ${wait} seconds before requesting a new code.`,
        });
      }
    }
  }

  /** Store a fresh OTP, then send it. Throws RpcException if SMS delivery fails. */
  private async issueOtp(user: OtpUser) {
    const nums = generateOtp6();
    await this.authRepository.changeUserOtp(user.id, nums);
    try {
      await sendSms(nums, user.phone!);
    } catch (err) {
      throw new RpcException({
        statusCode: 502,
        message:
          'We could not send the verification code by SMS. Please try resending in a moment.',
      });
    }
    return nums;
  }

  /** Validate an OTP: expiry, attempt limit, clears on success. Throws RpcException on failure. */
  private async assertValidOtp(user: OtpUser, otp: string) {
    if (!user.otp) {
      throw new RpcException({
        statusCode: 400,
        message: 'No verification code is active. Please request a new code.',
      });
    }
    if (user.otpExpiresAt && new Date(user.otpExpiresAt).getTime() < Date.now()) {
      await this.authRepository.clearOtp(user.id);
      throw new RpcException({
        statusCode: 400,
        message: 'The verification code has expired. Please request a new code.',
      });
    }
    if ((user.otpAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
      await this.authRepository.clearOtp(user.id);
      throw new RpcException({
        statusCode: 429,
        message: 'Too many incorrect attempts. Please request a new code.',
      });
    }
    if (user.otp !== otp) {
      const updated = await this.authRepository.incrementOtpAttempts(user.id);
      if ((updated.otpAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
        await this.authRepository.clearOtp(user.id);
        throw new RpcException({
          statusCode: 429,
          message: 'Too many incorrect attempts. Please request a new code.',
        });
      }
      throw new RpcException({
        statusCode: 400,
        message: 'The OTP you entered is incorrect. Please try again.',
      });
    }
    await this.authRepository.clearOtp(user.id);
  }

  async register(data: AuthRegisterDto): Promise<any> {
    const roleName = data.role;
    if (!roleName) {
      throw new RpcException(`Invalid role`);
    }
    const role = await this.authRepository.findRoleByName(roleName!);
    if (!role) {
      throw new RpcException(`Invalid role`);
    }
    data.role = role.id;
    const exists = await this.authRepository.findByPhone(data.phone);
    if (exists) {
      throw new RpcException('You are already registered. Please log in.');
    }
    const hashedPassword = await bcrypt.hash(data.password, 10);

    const uploadedFiles: any = {};
    try {
      console.log('spacesssssssssssssssssssssss');
      if (data.profilePhotoFile) {
        console.log('profilePhotoFile: ', data.profilePhotoFile);
        uploadedFiles.profilePhoto = await uploadToSpaces(
          data.profilePhotoFile,
          'users/profilePhotos',
        );
        console.log('uploadedFiles: ', uploadedFiles);
      }
      if (data.driverLicenseFile && role.name == 'GUEST') {
        uploadedFiles.driverLicenseId = await uploadToSpaces(
          data.driverLicenseFile,
          'users/driverLicenses',
        );
      }
      if (data.nationalIdFile && role.name == 'GUEST') {
        uploadedFiles.nationalId = await uploadToSpaces(
          data.nationalIdFile,
          'users/nationalIds',
        );
      }
    } catch (err) {
      console.log('space error: ', err);
      throw new RpcException('Error uploading files to space');
    }
    const nums = generateOtp6();

    let user;

    if (role.name == 'GUEST') {
      user = await this.authRepository.createGust(
        data,
        hashedPassword,
        uploadedFiles,
        nums,
      );
    } else {
      user = await this.authRepository.createUser(
        data,
        hashedPassword,
        uploadedFiles,
        nums,
      );
    }

    try {
      await sendSms(nums, data.phone);
    } catch (err) {
      // User row already exists; tell the client to use resend instead of re-registering.
      throw new RpcException({
        statusCode: 502,
        message:
          'Your account was created but we could not send the verification code by SMS. Please use resend code to try again.',
      });
    }

    // Email OTP is secondary: phone is the primary verification channel,
    // so an email failure must not fail registration. Report it via flag.
    let emailOtpSent = false;
    if (data.email) {
      try {
        await this.issueEmailOtp(user);
        emailOtpSent = true;
      } catch (err) {
        console.error('Email OTP send failed during register:', err);
      }
    }

    return { ...user, emailOtpSent };
  }

  async login(data: AuthLoginDto): Promise<{ user: User; tokens: AuthTokens }> {
    const user = await this.authRepository.findByPhone(data.phone);

    if (!user) {
      throw new RpcException({
        statusCode: 400,
        message: 'Invalid credentials',
      });
    }

    const isPasswordValid = await bcrypt.compare(data.password, user.password);
    if (!isPasswordValid) {
      throw new RpcException({
        statusCode: 404,
        message: 'Invalid credentials',
      });
    }

    if (user?.role?.name !== 'GUEST') {
      throw new RpcException({
        statusCode: 404,
        message: 'Invalid credentials',
      });
    }

    if (!user.isVerified) {
      this.assertResendCooldown(user);
      await this.issueOtp(user); // throws 502 with a clear message if SMS fails
      throw new RpcException({
        statusCode: 400,
        message: 'verify first',
      });
    }
    if (!user.isActive) {
      throw new RpcException({
        statusCode: 400,
        message:
          'Your account is not active. Please contact wheellol support for assistance.',
      });
    }
    const tokens = await this.generateTokens(user);

    await this.authRepository.saveRefreshToken(user.id, tokens.refreshToken);
    // delete user.password;

    return { user, tokens };
  }

  async loginAdmin(
    data: AuthLoginDto,
  ): Promise<{ user: User; tokens: AuthTokens }> {
    const user = await this.authRepository.findByPhone(data.phone);

    if (!user) {
      throw new RpcException({
        statusCode: 400,
        message: 'Invalid credentials',
      });
    }

    const isPasswordValid = await bcrypt.compare(data.password, user.password);
    if (!isPasswordValid) {
      throw new RpcException({
        statusCode: 404,
        message: 'Invalid credentials',
      });
    }
    if (user?.role?.name == 'GUEST') {
      throw new RpcException({
        statusCode: 404,
        message: 'Invalid credentials',
      });
    }

    console.log(
      'aksldkaskdaskdmlaksdk',
      user,
      !user?.isSuperAdmin && !user.isVerified,
    );
    if (!user?.isSuperAdmin && !user.isVerified) {
      this.assertResendCooldown(user);
      await this.issueOtp(user); // throws 502 with a clear message if SMS fails
      throw new RpcException({
        statusCode: 400,
        message: 'verify first',
      });
    }
    if (!user.isActive) {
      throw new RpcException({
        statusCode: 400,
        message:
          'Your account is not active. Please contact wheellol support for assistance.',
      });
    }

    const tokens = await this.generateTokens(user);

    await this.authRepository.saveRefreshToken(user.id, tokens.refreshToken);
    // delete user.password;

    return { user, tokens };
  }

  async requestPasswordReset(data: AuthRequestPasswordResetDto) {
    const user = await this.authRepository.findByPhone(data.phoneNumber);
    if (!user)
      throw new RpcException('This phone number does not match any account.');

    this.assertResendCooldown(user);
    await this.issueOtp(user);
    return new IResponse(true, 'OTP sent successfully');
  }

  // Step 2: Verify OTP & reset password
  async resetPassword(data: AuthResetPasswordDto) {
    const user = await this.authRepository.findByPhone(data.phoneNumber);
    if (!user) throw new RpcException('User not found');

    await this.assertValidOtp(user, data.otp);
    const hashedPassword = await bcrypt.hash(data.newPassword, 10);
    await this.authRepository.updatePassword(user.id, hashedPassword);

    return new IResponse(true, 'Password reset successfully');
  }

  async logout(userId: string, sessionId?: string): Promise<void> {
    await this.authRepository.removeRefreshToken(userId, sessionId);
  }

  async refreshToken(userId: string, refreshToken: string) {
    console.log('tokens: ', refreshToken);
    const session = await this.authRepository.findSessionByRefreshToken(
      userId,
      refreshToken,
    );
    console.log('sessions: ', session);
    if (!session) {
      throw new RpcException('Invalid refresh token');
    }

    const user = await this.authRepository.findById(session.userId);
    if (!user) throw new RpcException('User not found');

    const tokens = await this.generateTokens(user);
    await this.authRepository.updateRefreshToken(
      user.id,
      tokens.refreshToken,
      session.id,
    );

    return { user: user, tokens };
  }

  // ----------------- Password Management -----------------
  async changePassword(
    userId: string,
    data: AuthChangePasswordDto,
  ): Promise<any> {
    console.log('-----------------------: ', data, userId);
    const user = await this.authRepository.findById(userId);

    if (!user) throw new RpcException('User not found');

    const isOldPasswordValid = await bcrypt.compare(
      data.oldPassword,
      user.password,
    );
    if (!isOldPasswordValid)
      throw new RpcException('Old password is incorrect');

    const hashedPassword = await bcrypt.hash(data.newPassword, 10);
    await this.authRepository.updatePassword(userId, hashedPassword);
    // { message: 'Password changed successfully' }; // ✅ return success info
  }

  // ----------------- Email Verification -----------------

  /** Generate, store (hashed) and email a fresh email OTP. Throws RpcException 502 on SMTP failure. */
  private async issueEmailOtp(user: { id: string; email?: string | null }) {
    const code = generateOtp6();
    const hash = await bcrypt.hash(code, 10);
    await this.authRepository.setEmailOtp(user.id, hash);
    try {
      await sendEmailOtp(user.email!, code);
    } catch (err) {
      console.error('Email OTP send failed:', err);
      throw new RpcException({
        statusCode: 502,
        message:
          'We could not send the verification code by email. Please try again in a moment.',
      });
    }
  }

  /**
   * Request/resend email OTP. Generic success when the email is unknown
   * (no account enumeration); nothing is sent in that case.
   */
  async requestEmailOtp(email: string): Promise<void> {
    const user: any = await this.authRepository.findByEmail(email);
    if (!user) return;
    if (user.emailVerifiedAt) return; // already verified, nothing to send
    if (user.emailOtpLastSentAt) {
      const elapsed = Date.now() - new Date(user.emailOtpLastSentAt).getTime();
      if (elapsed < OTP_RESEND_COOLDOWN_MS) {
        const wait = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
        throw new RpcException({
          statusCode: 429,
          message: `Please wait ${wait} seconds before requesting a new code.`,
        });
      }
    }
    await this.issueEmailOtp(user);
  }

  async verifyEmailOtp(email: string, otp: string): Promise<void> {
    const user: any = await this.authRepository.findByEmail(email);
    if (!user || !user.emailOtpHash) {
      throw new RpcException({
        statusCode: 400,
        message: 'No verification code is active. Please request a new code.',
      });
    }
    if (
      user.emailOtpExpiresAt &&
      new Date(user.emailOtpExpiresAt).getTime() < Date.now()
    ) {
      await this.authRepository.clearEmailOtp(user.id);
      throw new RpcException({
        statusCode: 400,
        message: 'The verification code has expired. Please request a new code.',
      });
    }
    if ((user.emailOtpAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
      await this.authRepository.clearEmailOtp(user.id);
      throw new RpcException({
        statusCode: 429,
        message: 'Too many incorrect attempts. Please request a new code.',
      });
    }
    const ok = await bcrypt.compare(otp, user.emailOtpHash);
    if (!ok) {
      const updated: any =
        await this.authRepository.incrementEmailOtpAttempts(user.id);
      if ((updated.emailOtpAttempts ?? 0) >= OTP_MAX_ATTEMPTS) {
        await this.authRepository.clearEmailOtp(user.id);
        throw new RpcException({
          statusCode: 429,
          message: 'Too many incorrect attempts. Please request a new code.',
        });
      }
      throw new RpcException({
        statusCode: 400,
        message: 'The OTP you entered is incorrect. Please try again.',
      });
    }
    await this.authRepository.markEmailAsVerified(user.id);
  }

  /** Back-compat: token field now carries the 6-digit code, email identifies the user. */
  async verifyEmail(data: AuthVerifyEmailDto & { email?: string }): Promise<void> {
    if (!data.email) throw new RpcException('Invalid verification token');
    await this.verifyEmailOtp(data.email, data.token);
  }

  async resendVerification(email: string): Promise<void> {
    await this.requestEmailOtp(email);
  }

  async verifyPhone(otp: string, phone: string) {
    const user = await this.authRepository.findByPhone(phone);

    if (!user) {
      throw new RpcException({
        statusCode: 400,
        message: 'Please register again',
      });
    }

    await this.assertValidOtp(user, otp);

    return this.authRepository.changeUserStatus(user.id);

    // TODO: Integrate real email sending service
    // console.log(`Send verification email to ${emaphoneil} for user ${userId}`);
  }
  async verifyPhoneResend(phone: string) {
    const user = await this.authRepository.findByPhone(phone);

    if (!user) {
      throw new RpcException({
        statusCode: 400,
        message: 'Please register again',
      });
    }

    this.assertResendCooldown(user);
    await this.issueOtp(user);
    return new IResponse(true, 'OTP sent successfully');

    // TODO: Integrate real email sending service
    // console.log(`Send verification email to ${emaphoneil} for user ${userId}`);
  }
  // ----------------- Helper -----------------
  private async generateTokens(user: User): Promise<AuthTokens> {
    const payload = { sub: user.id, email: user.email };

    const accessToken = this.jwtService.sign(payload, { expiresIn: '1y' });
    const refreshToken = this.jwtService.sign(payload, { expiresIn: '3y' });

    return { accessToken, refreshToken };
  }

  async createSuperAdmin() {
    const user = await this.authRepository.createSuperAdmin();
  }
}
