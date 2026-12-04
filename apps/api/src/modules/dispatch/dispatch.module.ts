import { Module } from '@nestjs/common';
import { DispatchService } from './dispatch.service';
import { DispatchResolver } from './dispatch.resolver';
import { DispatchBoardService } from './dispatch-board.service';

@Module({
  providers: [DispatchService, DispatchBoardService, DispatchResolver],
  exports: [DispatchService],
})
export class DispatchModule {}