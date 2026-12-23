// auth.repository.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service'; // Adjust path to your Prisma service
import { Prisma, Role, User } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { AuthRegisterDto } from './auth.entity';
import { sendEmail } from '../utils/sendEmail';

@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ----------------- User Queries -----------------
  async findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { email },
      include: { role: true },
    });
  }
  async findByPhone(phone: string) {
    return this.prisma.user.findUnique({
      where: { phone },
      include: {
        role: { include: { rolePermissions: true } },
        guestProfile: true,
        hostProfile: true,
      },
    });
  }

  async findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { id },
      include: { role: true },
    });
  }

  async findRoleById(id: string) {
    return this.prisma.role.findUnique({ where: { id } });
  }
  async findRoleByName(name: string) {
    return this.prisma.role.findUnique({ where: { name } });
  }
  async createGust(
    data: AuthRegisterDto,
    hashedPassword: string,
    files?: {
      profilePhoto?: string;
      driverLicenseId?: string;
      nationalId?: string;
    },
    nums?: string,
  ): Promise<User> {
    const { firstName, lastName, email, phone, role } = data;

    return this.prisma.user.create({
      data: {
        firstName,
        lastName,
        email,
        phone,
        otp: nums,
        otpExpiresAt: nums ? new Date(Date.now() + 10 * 60 * 1000) : null,
        otpAttempts: 0,
        otpLastSentAt: nums ? new Date() : null,
        password: hashedPassword,
        profilePhoto: files?.profilePhoto,
        guestProfile: {
          create: {
            driverLicenseId: files?.driverLicenseId,
            nationalId: files?.nationalId,
          },
        },
        role: role ? { connect: { id: role } } : undefined,
      },
      include: { role: true, guestProfile: true },
    });
  }
  async createUser(
    data: AuthRegisterDto,
    hashedPassword: string,
    files?: {
      profilePhoto?: string;
    },
    nums?: string,
  ): Promise<User> {
    const { firstName, lastName, email, phone, role } = data;

    return this.prisma.user.create({
      data: {
        firstName,
        lastName,
        email,
        otp: nums,
        otpExpiresAt: nums ? new Date(Date.now() + 10 * 60 * 1000) : null,
        otpAttempts: 0,
        otpLastSentAt: nums ? new Date() : null,
        phone,
        password: hashedPassword,
        profilePhoto: files?.profilePhoto || undefined,
        role: role ? { connect: { id: role } } : undefined,
      },
      include: { role: true, guestProfile: true, hostProfile: true },
    });
  }

  // ----------------- Refresh Tokens -----------------
  async saveRefreshToken(userId: string, token: string): Promise<void> {
    const hashedToken = await bcrypt.hash(token, 10);
    await this.prisma.refreshToken.create({
      data: {
        token: hashedToken,
        userId,
      },
    });
  }

  async findSessionByRefreshToken(userId: string, token: string) {
    // Fetch only this user's sessions that are still valid
    const sessions = await this.prisma.refreshToken.findMany({
      where: {
        userId,
        expiresAt: { gt: new Date() }, // only not expired
      },
    });

    for (const session of sessions) {
      const isValid = await bcrypt.compare(token, session.token);
      if (isValid) return session;
    }

    return null; // no valid session found
  }

  async removeRefreshToken(userId: string, sessionId?: string): Promise<void> {
    if (sessionId) {
      await this.prisma.refreshToken.delete({ where: { id: sessionId } });
    } else {
      await this.prisma.refreshToken.deleteMany({ where: { userId } });
    }
  }

  async updateRefreshToken(
    userId: string,
    newToken: string,
    sessionId: string,
  ) {
    const hashedToken = await bcrypt.hash(newToken, 10);
    await this.prisma.refreshToken.update({
      where: { id: sessionId },
      data: { token: hashedToken, createdAt: new Date() },
    });
  }

  // ----------------- Password Management -----------------
  async updatePassword(userId: string, hashedPassword: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });
  }

  async generateResetToken(userId: string): Promise<string> {
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 3600 * 1000); // 1 hour expiry

    return token;
  }

  // async verifyResetToken(token: string): Promise<string | null> {
  //   const resetRecord = await this.prisma.passwordReset.findFirst({
  //     where: {
  //       expiresAt: { gt: new Date() },
  //     },
  //     orderBy: { createdAt: 'desc' },
  //   });
  //   if (!resetRecord) return null;
  //   return resetRecord.userId;
  // }

  // async invalidateResetToken(token: string): Promise<void> {
  //   await this.prisma.passwordReset.deleteMany({
  //     where: { expiresAt: { gt: new Date() } },
  //   });
  // }

  // // ----------------- Email Verification -----------------
  /** Store hashed email OTP with 10-min expiry, reset attempts, stamp send time. */
  async setEmailOtp(id: string, emailOtpHash: string) {
    const now = new Date();
    return this.prisma.user.update({
      where: { id },
      data: {
        emailOtpHash,
        emailOtpExpiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        emailOtpAttempts: 0,
        emailOtpLastSentAt: now,
      },
    });
  }
  async incrementEmailOtpAttempts(id: string) {
    return this.prisma.user.update({
      where: { id },
      data: { emailOtpAttempts: { increment: 1 } },
    });
  }
  async clearEmailOtp(id: string) {
    return this.prisma.user.update({
      where: { id },
      data: { emailOtpHash: null, emailOtpExpiresAt: null, emailOtpAttempts: 0 },
    });
  }
  async markEmailAsVerified(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        emailVerifiedAt: new Date(),
        emailOtpHash: null,
        emailOtpExpiresAt: null,
        emailOtpAttempts: 0,
      },
    });
  }



  // ----------------- Reset Password Email -----------------

  async sendResetPasswordEmail(email: string, token: string): Promise<void> {
    await sendEmail(
      email,
      'Reset your Wheellol password',
      `Use this code to reset your Wheellol password: ${token}. If you did not request this, ignore this email.`,
    );
  }

  async createSuperAdmin() {
    // Check if super admin already exists
    const existing = await this.prisma.user.findFirst({
      where: { isSuperAdmin: true },
    });
    if (existing) {
      return existing;
    }

    const hashedPassword = await bcrypt.hash('admin1111', 10);

    return this.prisma.user.create({
      data: {
        firstName: 'Super',
        lastName: 'Admin',
        email: 'superadmin@gmail.com',
        password: hashedPassword,
        phone: '0000000000',
        isSuperAdmin: true,
        role: {
          create: {
            name: 'SuperAdmin',
            description: 'Full access to the system',
          },
        },
      },
    });
  }

  async changeUserStatus(id: string) {
    return this.prisma.user.update({
      where: { id },
      data: {
        isVerified: true,
        otp: null,
        otpExpiresAt: null,
        otpAttempts: 0,
      },
    });
  }
  async changeUserOtp(id: string, otp: string) {
    const now = new Date();
    return this.prisma.user.update({
      where: { id },
      data: {
        otp,
        otpExpiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        otpAttempts: 0,
        otpLastSentAt: now,
      },
    });
  }
  async incrementOtpAttempts(id: string) {
    return this.prisma.user.update({
      where: { id },
      data: { otpAttempts: { increment: 1 } },
    });
  }
  async clearOtp(id: string) {
    return this.prisma.user.update({
      where: { id },
      data: { otp: null, otpExpiresAt: null, otpAttempts: 0 },
    });
  }
}
