import {
  Injectable,
  ConflictException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterDto } from './dto/register.dto';

export interface RegisterResponse {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly saltRounds: number;

  constructor(private readonly prisma: PrismaService) {
    this.saltRounds = parseInt(process.env.BCRYPT_SALT_ROUNDS ?? '10', 10);
  }

  /**
   * Registers a new user.
   * Throws ConflictException if the email is already taken.
   */
  async register(dto: RegisterDto): Promise<RegisterResponse> {
    // 1. Check for duplicate e-mail
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('An account with this e-mail already exists.');
    }

    // 2. Hash password
    let passwordHash: string;
    try {
      passwordHash = await bcrypt.hash(dto.password, this.saltRounds);
    } catch (err) {
      this.logger.error('Failed to hash password', err);
      throw new InternalServerErrorException('Could not process registration.');
    }

    // 3. Create user
    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        passwordHash,
        name: dto.name ?? null,
      },
      select: {
        id: true,
        email: true,
        name: true,
        createdAt: true,
      },
    });

    this.logger.log(`New user registered: ${user.email} (${user.id})`);
    return user;
  }
}
