import { Module } from "@nestjs/common";
import { ClientNotifierModule } from "../portal/client-notifier.module";
import { NotificationDispatcher } from "./notification-dispatcher.service";

// Módulo estreito do despachante: quem só precisa avisar usuários (ex.: Termos)
// importa este, sem puxar o NotificationModule (que depende do PortalModule).
@Module({
  imports: [ClientNotifierModule],
  providers: [NotificationDispatcher],
  exports: [NotificationDispatcher],
})
export class NotificationDispatcherModule {}
