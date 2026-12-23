import { Field, InputType } from '@nestjs/graphql';
import { MoneyAmount, TextLimit } from '../common/input-rules';

@InputType()
export class GoodsReceiptFreightInput {
  @TextLimit(20) @Field({ description: 'supplier_pays, we_pay or in_bill' }) terms!: string;
  @MoneyAmount() @Field(() => Number, { nullable: true }) amount?: number;
  @TextLimit(80) @Field(() => String, { nullable: true, description: 'A name not saved yet is added to the transporters. Empty: our own vehicle.' }) transporterName?: string;
  @TextLimit(40) @Field(() => String, { nullable: true }) lrNumber?: string;
  @TextLimit(20) @Field(() => String, { nullable: true }) vehicleNumber?: string;
}
