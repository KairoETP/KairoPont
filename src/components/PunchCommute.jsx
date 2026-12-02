export default function PunchCommute({ record }) {
  if (record?.veio_carro_proprio == null) return null;
  return (
    <div className="punch-commute-detail">
      <div>{record.veio_carro_proprio ? 'Veio de carro próprio' : 'Não veio de carro próprio'}</div>
      {record.carona_observacao && <div className="punch-commute-note">Carona: {record.carona_observacao}</div>}
    </div>
  );
}
