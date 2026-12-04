import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CustomersModule } from '../customers/customers.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { OperationsModule } from '../operations/operations.module';
import { PreparedDpsModule } from '../prepared-dps/prepared-dps.module';
import { TaxEngineModule } from '../tax-engine/tax-engine.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { ConversationalInvoiceController, ConversationalInvoicePageController } from './conversational/conversational-invoice.controller';
import { ConversationalInvoiceService } from './conversational/conversational-invoice.service';
import { SpeechTranscriptionService } from './conversational/speech-transcription.service';
import { FiscalAutopilotController } from './fiscal-autopilot.controller';
import { FiscalAutopilotService } from './fiscal-autopilot.service';

@Module({
  imports: [AuthModule, TenancyModule, CustomersModule, TaxEngineModule, PreparedDpsModule, OperationsModule, InvoicesModule],
  controllers: [FiscalAutopilotController, ConversationalInvoiceController, ConversationalInvoicePageController],
  providers: [FiscalAutopilotService, ConversationalInvoiceService, SpeechTranscriptionService],
  exports: [FiscalAutopilotService, ConversationalInvoiceService],
})
export class FiscalAutopilotModule {}
