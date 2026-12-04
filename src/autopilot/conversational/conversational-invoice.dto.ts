import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsNotEmpty, IsNumber, IsOptional, IsPositive, IsString, Length, Matches, MaxLength, ValidateNested } from 'class-validator';
import { CreateFiscalAutopilotDto } from '../dto/fiscal-autopilot.dto';

/** Explicit answers that complete or override what was understood from the message. */
export class ConversationalDraftAnswersDto {
  @ApiPropertyOptional({ description: 'Cliente já salvo (escolhido entre os candidatos devolvidos pelo rascunho).' })
  @IsOptional() @IsString() @IsNotEmpty() customer_id?: string;
  @ApiPropertyOptional({ description: 'CNPJ/CPF do tomador quando não foi entendido na mensagem.' })
  @IsOptional() @IsString() @MaxLength(32) customer_tax_id?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) customer_name?: string;
  @ApiPropertyOptional({ example: '3530607', description: 'Código IBGE do município do tomador (7 dígitos).' })
  @IsOptional() @Matches(/^\d{7}$/) customer_city_code?: string;
  @ApiPropertyOptional({ example: 2500 }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @IsPositive() amount?: number;
  @ApiPropertyOptional({ example: 'Serviços de consultoria empresarial' }) @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @IsDateString({ strict: true }) competence?: string;
  @ApiPropertyOptional({ enum: ['not_withheld', 'customer', 'intermediary'] })
  @IsOptional() @IsIn(['not_withheld', 'customer', 'intermediary']) iss_withholding?: 'not_withheld' | 'customer' | 'intermediary';
}

export class CreateConversationalDraftDto {
  @ApiProperty() @IsString() @IsNotEmpty() company_id!: string;
  @ApiProperty({ enum: ['test', 'production'], default: 'test' }) @IsIn(['test', 'production']) environment!: 'test' | 'production';
  @ApiProperty({ example: 'Emite uma nota de 2.500 reais para a Padaria Bom Pão LTDA, CNPJ 11.222.333/0001-81, de consultoria empresarial referente a novembro, sem retenção de ISS.' })
  @IsString() @IsNotEmpty() @MaxLength(4000) message!: string;
  @ApiPropertyOptional({ type: ConversationalDraftAnswersDto })
  @IsOptional() @ValidateNested() @Type(() => ConversationalDraftAnswersDto) answers?: ConversationalDraftAnswersDto;
}

export class CreateConversationalAudioDraftDto {
  @ApiProperty() @IsString() @IsNotEmpty() company_id!: string;
  @ApiProperty({ enum: ['test', 'production'], default: 'test' }) @IsIn(['test', 'production']) environment!: 'test' | 'production';
}

export class ConfirmConversationalInvoiceDto {
  @ApiProperty({ type: CreateFiscalAutopilotDto, description: 'Exatamente o `autopilot_request` devolvido pelo rascunho.' })
  @ValidateNested() @Type(() => CreateFiscalAutopilotDto) autopilot_request!: CreateFiscalAutopilotDto;
  @ApiProperty({ description: 'confirmation_hash devolvido pelo rascunho; prova que o humano confirmou exatamente este pedido.' })
  @IsString() @Length(64, 64) confirmation_hash!: string;
}
