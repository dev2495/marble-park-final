import { Module } from '@nestjs/common';
import { WebsiteEnquiryController } from './website-enquiry.controller';
import { WebsiteEnquiriesResolver } from './website-enquiries.resolver';
import { WebsiteEnquiriesService } from './website-enquiries.service';

@Module({
  controllers: [WebsiteEnquiryController],
  providers: [WebsiteEnquiriesService, WebsiteEnquiriesResolver],
})
export class WebsiteModule {}
