import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module';
import { WebsiteEnquiryController } from './website-enquiry.controller';
import { WebsiteEnquiriesResolver } from './website-enquiries.resolver';
import { WebsiteEnquiriesService } from './website-enquiries.service';

@Module({
  imports: [LeadsModule],
  controllers: [WebsiteEnquiryController],
  providers: [WebsiteEnquiriesService, WebsiteEnquiriesResolver],
})
export class WebsiteModule {}
