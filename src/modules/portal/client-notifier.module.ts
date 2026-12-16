import { Module } from "@nestjs/common";
import { ClientNotifierService } from "./client-notifier.service";
import { PushSenderService } from "./push-sender.service";

// Módulo estreito (só o aviso ao cliente e o envio de push): quem precisa avisar
// importa este, sem puxar o PortalModule inteiro e sem criar ciclo de módulos.
@Module({
  providers: [PushSenderService, ClientNotifierService],
  exports: [ClientNotifierService, PushSenderService],
})
export class ClientNotifierModule {}
