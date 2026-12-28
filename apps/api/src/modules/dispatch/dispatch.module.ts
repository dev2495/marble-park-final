import { Module } from '@nestjs/common';
import { ReceivablesModule } from '../receivables/receivables.module';
import { DispatchService } from './dispatch.service';
import { DispatchResolver } from './dispatch.resolver';
import { DispatchBoardService } from './dispatch-board.service';
import { DispatchDeskService } from './dispatch-desk.service';
import { DispatchLoadService } from './dispatch-load.service';

@Module({
  imports: [ReceivablesModule],
  providers: [DispatchService, DispatchBoardService, DispatchDeskService, DispatchLoadService, DispatchResolver],
  exports: [DispatchService, DispatchLoadService],
})
export class DispatchModule {}