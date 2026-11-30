-- Solo local (`db reset`): cuenta admin de pruebas. Nunca se aplica a la nube.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new
) values (
  '00000000-0000-0000-0000-000000000000',
  'a0000000-0000-0000-0000-000000000001', 'authenticated', 'authenticated',
  'admin@gmail.com', crypt('admin123', gen_salt('bf')), now(),
  '{"provider": "email", "providers": ["email"]}', '{}', now(), now(),
  '', '', '', ''
);

insert into auth.identities (
  id, user_id, provider_id, provider, identity_data, created_at, updated_at
) values (
  gen_random_uuid(), 'a0000000-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'email',
  '{"sub": "a0000000-0000-0000-0000-000000000001", "email": "admin@gmail.com", "email_verified": true}',
  now(), now()
);

insert into public.admins (user_id)
values ('a0000000-0000-0000-0000-000000000001');

-- Datos de muestra para ver el portal con vida. Fechas relativas a hoy: el
-- historial siempre llega hasta el mes en curso. Los pagos pasan por
-- `register_payment`, así que comisiones y estados salen de la lógica real.
select set_config(
  'request.jwt.claims',
  '{"sub": "a0000000-0000-0000-0000-000000000001", "role": "authenticated", "email": "admin@gmail.com"}',
  false
);

insert into public.products (name, description, price, is_active) values
  ('Sitio Web Básico', 'Página de presentación de hasta 5 secciones.', 280000, true),
  ('Sitio Web Profesional', 'Sitio corporativo a medida con blog.', 650000, true),
  ('Tienda en Línea', 'Catálogo, carrito y pasarela de pagos.', 890000, true),
  ('Gestión de Redes Sociales', '12 publicaciones al mes en dos redes.', 450000, true),
  ('Contenido Mensual', 'Fotografía, video corto y copys del mes.', 720000, true),
  ('Pauta Digital', 'Gestión de campañas en Meta y Google (sin inversión).', 1200000, true),
  ('SEO Mensual', 'Optimización técnica y de contenidos.', 580000, true),
  ('Hosting y Mantenimiento', 'Alojamiento, respaldos y actualizaciones.', 120000, true),
  ('Email Marketing', 'Dos campañas al mes y automatizaciones.', 340000, true),
  ('Community Manager Premium', 'Atención de comunidad todos los días.', 1500000, true),
  ('Branding Continuo', 'Acompañamiento de marca. Ya no se vende.', 950000, false);

insert into public.partners
  (name, contact_name, email, phone, receiving_account) values
  ('Nova Agencia Digital', 'Santiago Uribe', 'santiago@nova.example.com', '3101234501', 'Bancolombia ahorros 123-456789-01'),
  ('Estudio Pixel', 'Juliana Ardila', 'juliana@pixel.example.com', '3112345602', 'Nequi 3112345602'),
  ('Camila Restrepo Consultora', 'Camila Restrepo', 'camila@restrepo.example.com', '3123456703', 'Davivienda ahorros 0550-4421-8830'),
  ('Latido Creativo', 'Iván Cadavid', 'ivan@latido.example.com', '3134567804', 'Bancolombia corriente 098-765432-11'),
  ('Grupo Vértice', 'Lorena Palacio', 'lorena@vertice.example.com', '3145678905', 'BBVA ahorros 0013-0456-77'),
  ('Andes Growth', 'Mateo Sierra', 'mateo@andesgrowth.example.com', '3156789006', 'Nequi 3156789006'),
  ('Marea Studio', 'Sofía Naranjo', 'sofia@marea.example.com', '3167890107', 'Daviplata 3167890107'),
  ('Órbita Medios', 'Gabriel Toro', 'gabriel@orbita.example.com', '3178901208', 'Bancolombia ahorros 321-654987-02');

insert into public.clients (name, contact_name, email, phone) values
  ('Panadería La Espiga', 'Marta Gómez', 'marta@laespiga.example.com', '3001000101'),
  ('Clínica Dental Sonrisa Viva', 'Andrés Londoño', 'andres@sonrisaviva.example.com', '3001000102'),
  ('Ferretería El Tornillo Feliz', 'Jorge Ramírez', 'jorge@tornillofeliz.example.com', '3001000103'),
  ('Boutique Aurora', 'Valentina Cruz', 'valentina@aurora.example.com', '3001000104'),
  ('Restaurante Sabor Criollo', 'Camilo Duarte', 'camilo@saborcriollo.example.com', '3001000105'),
  ('Gimnasio Fuerza Total', 'Laura Pineda', 'laura@fuerzatotal.example.com', '3001000106'),
  ('Inmobiliaria Horizonte', 'Sergio Mejía', 'sergio@horizonte.example.com', '3001000107'),
  ('Café de Origen Altiplano', 'Daniela Ospina', 'daniela@altiplano.example.com', '3001000108'),
  ('Taller Mecánico Rueda Libre', 'Héctor Salazar', 'hector@ruedalibre.example.com', '3001000109'),
  ('Floristería Pétalo', 'Paula Benítez', 'paula@petalo.example.com', '3001000110'),
  ('Colegio Nuevo Amanecer', 'Rosa Cárdenas', 'rosa@nuevoamanecer.example.com', '3001000111'),
  ('Distribuidora Andina de Alimentos', 'Felipe Arango', 'felipe@andina.example.com', '3001000112'),
  ('Estudio Jurídico Mora & Asociados', 'Natalia Mora', 'natalia@moraasociados.example.com', '3001000113'),
  ('Veterinaria Patas Felices', 'Ricardo Torres', 'ricardo@patasfelices.example.com', '3001000114'),
  ('Hotel Boutique Casa Vieja', 'Isabel Herrera', 'isabel@casavieja.example.com', '3001000115'),
  ('Óptica Visión Clara', 'Mauricio Vélez', 'mauricio@visionclara.example.com', '3001000116'),
  ('Constructora Cimientos del Valle', 'Juan Pablo Ríos', 'juanpablo@cimientos.example.com', '3001000117'),
  ('Spa Armonía', 'Carolina Zapata', 'carolina@armonia.example.com', '3001000118'),
  ('Academia de Idiomas Babel', 'Esteban Correa', 'esteban@babel.example.com', '3001000119'),
  ('Librería Páginas', 'Tatiana Montoya', 'tatiana@paginas.example.com', '3001000120'),
  ('Cervecería Artesanal Montaña', 'Nicolás Franco', 'nicolas@montana.example.com', '3001000121'),
  ('Joyería Brillo Eterno', 'Adriana Quintero', 'adriana@brillo.example.com', '3001000122'),
  ('Farmacia Salud Hoy', 'Leonardo Suárez', 'leonardo@saludhoy.example.com', '3001000123'),
  ('Escuela de Baile Ritmo Latino', 'Mariana Giraldo', 'mariana@ritmolatino.example.com', '3001000124');

-- Una fila por suscripción. `days_ago`: antigüedad del ciclo (negativo = aún
-- no empieza). `unpaid`: mensualidades más recientes sin pagar (1 = vencida
-- reciente, 3 = mora). `active_months`: meses que duró antes de suspenderse o
-- cancelarse.
create temporary table seed_subs (
  client text, product text, partner text, price integer, commission integer,
  commission_type text, commission_months integer, receiver text,
  days_ago integer, status text, unpaid integer, active_months integer
);
insert into seed_subs values
  ('Panadería La Espiga', 'Gestión de Redes Sociales', 'Nova Agencia Digital', 450000, 90000, 'indefinite', null, 'agency', 320, 'active', 0, null),
  ('Panadería La Espiga', 'Hosting y Mantenimiento', null, 120000, 0, 'indefinite', null, 'agency', 320, 'active', 0, null),
  ('Clínica Dental Sonrisa Viva', 'Pauta Digital', 'Estudio Pixel', 1200000, 180000, 'indefinite', null, 'agency', 290, 'active', 1, null),
  ('Clínica Dental Sonrisa Viva', 'SEO Mensual', 'Estudio Pixel', 580000, 87000, 'months', 6, 'agency', 200, 'active', 0, null),
  ('Ferretería El Tornillo Feliz', 'Hosting y Mantenimiento', null, 120000, 0, 'indefinite', null, 'agency', 250, 'active', 2, null),
  ('Ferretería El Tornillo Feliz', 'Sitio Web Básico', 'Andes Growth', 280000, 28000, 'once', null, 'partner', 250, 'active', 0, null),
  ('Boutique Aurora', 'Tienda en Línea', 'Latido Creativo', 890000, 133500, 'indefinite', null, 'partner', 270, 'active', 0, null),
  ('Boutique Aurora', 'Gestión de Redes Sociales', 'Latido Creativo', 450000, 67500, 'indefinite', null, 'partner', 270, 'active', 1, null),
  ('Restaurante Sabor Criollo', 'Community Manager Premium', 'Grupo Vértice', 1500000, 300000, 'indefinite', null, 'agency', 230, 'active', 3, null),
  ('Restaurante Sabor Criollo', 'Contenido Mensual', null, 720000, 0, 'indefinite', null, 'agency', 150, 'suspended', 2, 4),
  ('Gimnasio Fuerza Total', 'Pauta Digital', 'Marea Studio', 1200000, 240000, 'months', 8, 'partner', 180, 'active', 0, null),
  ('Gimnasio Fuerza Total', 'Email Marketing', null, 340000, 0, 'indefinite', null, 'agency', 170, 'active', 1, null),
  ('Inmobiliaria Horizonte', 'Sitio Web Profesional', 'Grupo Vértice', 650000, 97500, 'indefinite', null, 'agency', 300, 'active', 0, null),
  ('Inmobiliaria Horizonte', 'Pauta Digital', 'Grupo Vértice', 1200000, 180000, 'indefinite', null, 'agency', 300, 'active', 0, null),
  ('Inmobiliaria Horizonte', 'SEO Mensual', 'Nova Agencia Digital', 580000, 58000, 'indefinite', null, 'agency', 210, 'active', 2, null),
  ('Café de Origen Altiplano', 'Tienda en Línea', 'Camila Restrepo Consultora', 890000, 89000, 'indefinite', null, 'partner', 140, 'active', 0, null),
  ('Café de Origen Altiplano', 'Contenido Mensual', 'Camila Restrepo Consultora', 720000, 72000, 'indefinite', null, 'partner', 140, 'active', 0, null),
  ('Taller Mecánico Rueda Libre', 'Hosting y Mantenimiento', null, 120000, 0, 'indefinite', null, 'agency', 310, 'active', 0, null),
  ('Taller Mecánico Rueda Libre', 'Gestión de Redes Sociales', null, 450000, 0, 'indefinite', null, 'agency', 95, 'active', 1, null),
  ('Floristería Pétalo', 'Gestión de Redes Sociales', 'Andes Growth', 450000, 45000, 'months', 3, 'agency', 120, 'active', 0, null),
  ('Colegio Nuevo Amanecer', 'Sitio Web Profesional', null, 650000, 0, 'indefinite', null, 'agency', 360, 'active', 0, null),
  ('Colegio Nuevo Amanecer', 'Email Marketing', null, 340000, 0, 'indefinite', null, 'agency', 360, 'active', 1, null),
  ('Distribuidora Andina de Alimentos', 'SEO Mensual', 'Grupo Vértice', 580000, 87000, 'indefinite', null, 'agency', 190, 'active', 0, null),
  ('Distribuidora Andina de Alimentos', 'Pauta Digital', 'Grupo Vértice', 1200000, 180000, 'indefinite', null, 'agency', 190, 'active', 2, null),
  ('Estudio Jurídico Mora & Asociados', 'Sitio Web Profesional', null, 650000, 0, 'indefinite', null, 'agency', 160, 'active', 0, null),
  ('Estudio Jurídico Mora & Asociados', 'SEO Mensual', null, 580000, 0, 'indefinite', null, 'agency', 160, 'active', 0, null),
  ('Veterinaria Patas Felices', 'Gestión de Redes Sociales', 'Marea Studio', 450000, 45000, 'indefinite', null, 'agency', 100, 'active', 1, null),
  ('Hotel Boutique Casa Vieja', 'Tienda en Línea', 'Nova Agencia Digital', 890000, 178000, 'indefinite', null, 'partner', 260, 'active', 0, null),
  ('Hotel Boutique Casa Vieja', 'Pauta Digital', 'Nova Agencia Digital', 1200000, 240000, 'indefinite', null, 'partner', 260, 'active', 0, null),
  ('Hotel Boutique Casa Vieja', 'Community Manager Premium', 'Nova Agencia Digital', 1500000, 300000, 'indefinite', null, 'partner', 90, 'active', 0, null),
  ('Óptica Visión Clara', 'Sitio Web Básico', 'Latido Creativo', 280000, 28000, 'once', null, 'agency', 75, 'active', 0, null),
  ('Óptica Visión Clara', 'Hosting y Mantenimiento', null, 120000, 0, 'indefinite', null, 'agency', 75, 'active', 0, null),
  ('Constructora Cimientos del Valle', 'Branding Continuo', 'Andes Growth', 950000, 95000, 'indefinite', null, 'agency', 340, 'cancelled', 0, 7),
  ('Constructora Cimientos del Valle', 'Sitio Web Profesional', 'Andes Growth', 650000, 65000, 'indefinite', null, 'agency', 340, 'active', 0, null),
  ('Spa Armonía', 'Contenido Mensual', 'Camila Restrepo Consultora', 720000, 108000, 'indefinite', null, 'partner', 60, 'active', 0, null),
  ('Spa Armonía', 'Gestión de Redes Sociales', 'Camila Restrepo Consultora', 450000, 67500, 'indefinite', null, 'partner', 60, 'active', 1, null),
  ('Academia de Idiomas Babel', 'Pauta Digital', 'Estudio Pixel', 1200000, 120000, 'months', 4, 'agency', 130, 'active', 2, null),
  ('Librería Páginas', 'Tienda en Línea', null, 890000, 0, 'indefinite', null, 'agency', 220, 'active', 3, null),
  ('Cervecería Artesanal Montaña', 'Community Manager Premium', 'Órbita Medios', 1500000, 225000, 'indefinite', null, 'agency', 180, 'suspended', 1, 5),
  ('Cervecería Artesanal Montaña', 'Pauta Digital', 'Órbita Medios', 1200000, 180000, 'months', 6, 'agency', 180, 'cancelled', 0, 4),
  ('Joyería Brillo Eterno', 'Tienda en Línea', 'Marea Studio', 890000, 133500, 'indefinite', null, 'partner', 55, 'active', 0, null),
  ('Joyería Brillo Eterno', 'SEO Mensual', null, 580000, 0, 'indefinite', null, 'agency', 55, 'active', 0, null),
  ('Farmacia Salud Hoy', 'Email Marketing', null, 340000, 0, 'indefinite', null, 'agency', 35, 'active', 0, null),
  ('Farmacia Salud Hoy', 'Hosting y Mantenimiento', null, 120000, 0, 'indefinite', null, 'agency', -6, 'pending', 0, null),
  ('Escuela de Baile Ritmo Latino', 'Sitio Web Básico', null, 280000, 0, 'indefinite', null, 'agency', 12, 'pending', 0, null),
  ('Escuela de Baile Ritmo Latino', 'Gestión de Redes Sociales', 'Estudio Pixel', 450000, 67500, 'indefinite', null, 'agency', 9, 'pending', 0, null);

insert into public.subscriptions (
  client_id, product_id, partner_id, price, commission, commission_type,
  commission_months, receiver, cycle_date, status
)
select c.id, p.id, pa.id, t.price, t.commission, t.commission_type,
  t.commission_months, t.receiver,
  (now() at time zone 'America/Bogota')::date - t.days_ago,
  case t.status when 'pending' then 'pending' else 'active' end
from seed_subs t
join public.clients c on c.name = t.client
join public.products p on p.name = t.product
left join public.partners pa on pa.name = t.partner;

select public.generate_installments();

do $$
declare
  today date := (now() at time zone 'America/Bogota')::date;
  s record;
  inst record;
  n integer;
  i integer;
  method text;
begin
  for s in
    select sb.id, sb.cycle_date, t.status, t.unpaid, t.active_months
    from seed_subs t
    join public.clients c on c.name = t.client
    join public.products p on p.name = t.product
    join public.subscriptions sb
      on sb.client_id = c.id and sb.product_id = p.id
  loop
    if s.active_months is not null then
      delete from public.installments
      where subscription_id = s.id
        and due_date >= (s.cycle_date + make_interval(months => s.active_months))::date;
    end if;
    if s.status <> 'pending' then
      select count(*) into n from public.installments
        where subscription_id = s.id;
      i := 0;
      for inst in
        select id, amount, due_date from public.installments
        where subscription_id = s.id order by due_date
        limit greatest(n - s.unpaid, 0)
      loop
        method := (array['transfer', 'transfer', 'transfer', 'cash', 'other'])
          [1 + (abs(hashtext(s.id::text)) + i) % 5];
        perform public.register_payment(
          s.id, inst.amount, least(today, inst.due_date + (i % 4)), method,
          case method when 'cash' then ''
            else 'REF-' || (100000 + (abs(hashtext(s.id::text)) + i * 7919) % 900000) end,
          gen_random_uuid()
        );
        i := i + 1;
      end loop;
      if s.status in ('suspended', 'cancelled') then
        update public.subscriptions set status = s.status where id = s.id;
      end if;
    end if;
  end loop;
end $$;

-- Cambios de condiciones para que el historial tenga qué mostrar.
update public.subscriptions set price = 480000
where client_id = (select id from public.clients where name = 'Panadería La Espiga')
  and product_id = (select id from public.products where name = 'Gestión de Redes Sociales');
update public.subscriptions set commission = 150000
where client_id = (select id from public.clients where name = 'Clínica Dental Sonrisa Viva')
  and product_id = (select id from public.products where name = 'Pauta Digital');
update public.subscriptions set receiver = 'agency'
where client_id = (select id from public.clients where name = 'Café de Origen Altiplano')
  and product_id = (select id from public.products where name = 'Contenido Mensual');

-- Órbita Medios se inactiva después de tener suscripciones.
update public.partners set is_active = false where name = 'Órbita Medios';

drop table seed_subs;
select set_config('request.jwt.claims', '', false);
